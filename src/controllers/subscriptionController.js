const Transaction = require('../models/Transaction');
const User = require('../models/User');
const Razorpay = require('razorpay');
const crypto = require('crypto');
const ConnectionRequest = require('../models/ConnectionRequest');
const { planInfo, countConnections, PLAN_LIMITS } = require('../utils/plan');

const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID || 'rzp_test_placeholder',
    key_secret: process.env.RAZORPAY_KEY_SECRET || 'placeholder_secret',
});

// Plan prices in INR. The server decides the price; the amount sent by the app is not trusted.
// Keep in sync with the PLANS list in the app's payment screen.
const PLAN_PRICES = {
    basic: 99,
    premium: 199,
    vip: 299,
};

exports.initiatePayment = async (req, res) => {
    try {
        const { plan } = req.body;
        const userId = req.user.id;

        if (!plan || !Object.prototype.hasOwnProperty.call(PLAN_PRICES, plan)) {
            return res.status(400).json({
                success: false,
                message: 'Please choose a valid plan.'
            });
        }

        // Always charge the server-side price for the chosen plan
        const amount = PLAN_PRICES[plan];

        // Razorpay amount is in paise (1 INR = 100 paise)
        const options = {
            amount: amount * 100,
            currency: 'INR',
            receipt: `receipt_${Date.now()}`,
        };

        const order = await razorpay.orders.create(options);

        const transaction = await Transaction.create({
            user: userId,
            amount,
            plan,
            transactionId: order.id,
            status: 'pending',
            metadata: { orderId: order.id }
        });

        return res.status(201).json({
            success: true,
            data: {
                orderId: order.id,
                amount: order.amount,
                currency: order.currency,
                key: process.env.RAZORPAY_KEY_ID
            }
        });
    } catch (error) {
        console.error('Initiate payment error:', error);
        return res.status(500).json({
            success: false,
            message: 'Server error'
        });
    }
};

exports.confirmPayment = async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
        const userId = req.user.id;

        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
            return res.status(400).json({
                success: false,
                message: 'Payment details are missing'
            });
        }

        // Verify signature
        const text = razorpay_order_id + "|" + razorpay_payment_id;
        const generated_signature = crypto
            .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET || 'placeholder_secret')
            .update(text)
            .digest("hex");

        if (generated_signature !== razorpay_signature) {
            return res.status(400).json({
                success: false,
                message: "We couldn't verify this payment. Please contact us before paying again."
            });
        }

        const transaction = await Transaction.findOne({ transactionId: razorpay_order_id, user: userId });

        if (!transaction) {
            return res.status(404).json({
                success: false,
                message: 'Transaction not found'
            });
        }

        // The plan is the one the order was created (and paid) for, never one sent at confirm time
        const plan = transaction.plan;

        // A payment that was already confirmed must not extend or change the subscription again
        if (transaction.status === 'success') {
            const existingUser = await User.findById(userId);
            return res.status(200).json({
                success: true,
                message: 'Subscription already active',
                subscription: existingUser ? existingUser.subscription : undefined
            });
        }

        transaction.status = 'success';
        transaction.metadata = { ...transaction.metadata, razorpay_payment_id };
        await transaction.save();

        const user = await User.findById(userId);
        user.subscription = {
            type: plan,
            startDate: new Date(),
            endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            autoRenew: true
        };
        user.userType = plan === 'vip' ? 'vip' : 'premium';
        await user.save();

        return res.status(200).json({
            success: true,
            message: 'Subscription updated successfully',
            subscription: user.subscription
        });

    } catch (error) {
        console.error('Confirm payment error:', error);
        return res.status(500).json({
            success: false,
            message: 'Server error'
        });
    }
};

/**
 * @desc    The user's plan right now: which plan, when it ends, connections used.
 *          An ended plan is reported as Free (expiredPlan says which plan ended).
 * @route   GET /api/subscription/status
 */
exports.getStatus = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('subscription');
        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }
        const info = planInfo(user);
        const used = await countConnections(ConnectionRequest, req.user.id);
        const endMs = info.endDate ? new Date(info.endDate).getTime() : null;
        const daysLeft = !info.expired && info.plan !== 'free' && endMs
            ? Math.max(0, Math.ceil((endMs - Date.now()) / 86400000))
            : null;

        return res.status(200).json({
            success: true,
            data: {
                plan: info.plan,
                limit: info.limit,
                used,
                endDate: info.expired ? null : info.endDate,
                daysLeft,
                expiredPlan: info.expiredPlan,
                expiredOn: info.expired ? info.endDate : null,
                plans: Object.keys(PLAN_PRICES).map((id) => ({ id, price: PLAN_PRICES[id], limit: PLAN_LIMITS[id], days: 30 })),
                freeLimit: PLAN_LIMITS.free,
            },
        });
    } catch (error) {
        console.error('Subscription status error:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};
