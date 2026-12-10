

// config/database.js
const mongoose = require('mongoose');

// Connects to MongoDB at startup.
// If the database can't be reached (no internet, this computer's IP isn't on the Atlas
// Network Access list, the Atlas cluster is paused…), the server no longer stops: it keeps
// trying every few seconds (5s, 10s, 20s, then every 30s) and starts as soon as the
// database answers. After that first connection, mongoose reconnects by itself if the
// link drops.
const FIRST_RETRY_MS = 5 * 1000;
const MAX_RETRY_MS = 30 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A short, plain hint for the most common reasons the connection fails
const hintFor = (error) => {
    const text = `${(error && error.name) || ''} ${(error && error.message) || ''}`;
    if (/auth(entication)? failed|bad auth/i.test(text)) {
        return 'The database user name or password in MONGO_URI is wrong. Check MONGO_URI in .env (or in Render\'s environment settings).';
    }
    if (/whitelist|ServerSelection|ReplicaSetNoPrimary|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|querySrv|timed out/i.test(text)) {
        return 'Check your internet connection, and that this computer\'s IP address is allowed in MongoDB Atlas > Network Access.';
    }
    return '';
};

// Mistakes in the address itself won't fix themselves, so retrying is pointless
const isConfigError = (error) =>
    !!error && (error.name === 'MongoParseError' || /Invalid scheme|Invalid connection string|URI malformed/i.test(error.message || ''));

const connectDB = async () => {
    if (!process.env.MONGO_URI) {
        console.error('FATAL: MONGO_URI is not set in .env. The server needs a database address to start.');
        process.exit(1);
    }

    for (let attempt = 1; ; attempt++) {
        try {
            const conn = await mongoose.connect(process.env.MONGO_URI);
            if (attempt > 1) console.log(`MongoDB connected after ${attempt} attempts.`);
            console.log(`MongoDB Connected: ${conn.connection.host}`);
            return conn;
        } catch (error) {
            console.error(`❌ MongoDB connection failed (attempt ${attempt}): ${error.message}`);
            if (isConfigError(error)) {
                console.error('FATAL: MONGO_URI is not a valid MongoDB address. Fix it in .env and restart.');
                process.exit(1);
            }
            const hint = hintFor(error);
            if (hint) console.error(`   ${hint}`);
            const wait = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(attempt - 1, 3));
            console.error(`   Trying again in ${Math.round(wait / 1000)} seconds…`);
            await sleep(wait);
        }
    }
};

module.exports = connectDB;
