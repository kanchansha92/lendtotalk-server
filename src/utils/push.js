// utils/push.js
const { Expo } = require('expo-server-sdk');

const expo = new Expo();

/**
 * Send an Expo push notification to a single user.
 * Safe to call with a user that has no token — it just no-ops.
 *
 * @param {object} user  A User document (must contain pushToken)
 * @param {object} opts  { title, body, data }
 */
async function sendPushToUser(user, { title, body, data, channelId, ttl } = {}) {
    const token = user?.pushToken;
    if (!token || !Expo.isExpoPushToken(token)) return;

    try {
        const messages = [{
            to: token,
            sound: 'default',
            title,
            body,
            data: data || {},
            channelId: channelId || 'messages', // must match the Android channel in notificationService.ts
            priority: 'high',
            ...(ttl ? { ttl } : {}),
        }];

        const chunks = expo.chunkPushNotifications(messages);
        for (const chunk of chunks) {
            await expo.sendPushNotificationsAsync(chunk);
        }
    } catch (e) {
        console.error('sendPushToUser error:', e);
    }
}

module.exports = { sendPushToUser };