const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const faker = require('faker');

// Use environment variable for token (safer)
const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
    console.error('BOT_TOKEN environment variable not set');
    process.exit(1);
}
const bot = new TelegramBot(BOT_TOKEN, { polling: true });
const sessions = new Map();

// ---------- Instagram API (no proxy needed on Render) ----------
const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36'
];

async function getInstagramHeaders() {
    const userAgent = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
    const session = axios.create({ timeout: 30000 });
    session.defaults.headers.common['User-Agent'] = userAgent;
    session.defaults.headers.common['Accept'] = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8';
    session.defaults.headers.common['Accept-Language'] = 'en-US,en;q=0.9';
    
    const resp = await session.get('https://www.instagram.com/');
    const setCookie = resp.headers['set-cookie'] || [];
    const cookies = {};
    setCookie.forEach(c => {
        const [pair] = c.split(';');
        const [key, val] = pair.split('=');
        if (key && val) cookies[key.trim()] = val.trim();
    });
    const datr = cookies.datr;
    const csrftoken = cookies.csrftoken;
    const mid = cookies.mid;
    if (!datr || !csrftoken || !mid) throw new Error('Missing cookies');
    
    const html = resp.data;
    const appIdMatch = html.match(/APP_ID":"([^"]+)"/);
    const rolloutMatch = html.match(/rollout_hash":"([^"]+)"/);
    if (!appIdMatch || !rolloutMatch) throw new Error('Missing app_id or rollout');
    const appId = appIdMatch[1];
    const rollout = rolloutMatch[1];
    
    const cookieStr = `dpr=3; csrftoken=${csrftoken}; mid=${mid}; ig_nrcb=1; ig_did=; datr=${datr}`;
    return {
        headers: {
            'authority': 'www.instagram.com',
            'accept': '*/*',
            'accept-language': 'en-US,en;q=0.9',
            'content-type': 'application/x-www-form-urlencoded',
            'cookie': cookieStr,
            'origin': 'https://www.instagram.com',
            'referer': 'https://www.instagram.com/accounts/signup/email/',
            'user-agent': userAgent,
            'x-csrftoken': csrftoken,
            'x-ig-app-id': appId,
            'x-instagram-ajax': rollout,
            'x-requested-with': 'XMLHttpRequest'
        },
        csrftoken, mid, datr
    };
}

function generateUsername(baseName, email) {
    let clean = baseName.toLowerCase().replace(/[^a-z0-9]/g, '');
    let local = email.split('@')[0].toLowerCase().replace(/\d+/g, '');
    let candidates = [clean, local].filter(c => c.length >= 3);
    let chosen = candidates.length ? candidates[Math.floor(Math.random() * candidates.length)] : 'user';
    return (chosen + Math.floor(Math.random() * 9900 + 100)).slice(0, 30);
}

async function sendVerifyEmail(headersObj, email) {
    const data = new URLSearchParams({ device_id: headersObj.mid, email });
    const resp = await axios.post(
        'https://www.instagram.com/api/v1/accounts/send_verify_email/',
        data.toString(),
        { headers: headersObj.headers, timeout: 30000 }
    );
    return resp.data;
}

async function validateCode(headersObj, email, code) {
    const data = new URLSearchParams({ code, device_id: headersObj.mid, email });
    const headers = { ...headersObj.headers, referer: 'https://www.instagram.com/accounts/signup/emailConfirmation/' };
    const resp = await axios.post(
        'https://www.instagram.com/api/v1/accounts/check_confirmation_code/',
        data.toString(),
        { headers, timeout: 30000 }
    );
    return resp.data;
}

async function createAccount(headersObj, email, signupCode) {
    const firstname = faker.name.firstName();
    const username = generateUsername(firstname, email);
    const password = `${firstname}@${Math.floor(Math.random() * 899 + 111)}`;
    const data = new URLSearchParams({
        enc_password: `#PWD_INSTAGRAM_BROWSER:0:${Math.floor(Date.now()/1000)}:${password}`,
        email, username, first_name: firstname,
        month: Math.floor(Math.random() * 12) + 1,
        day: Math.floor(Math.random() * 28) + 1,
        year: Math.floor(Math.random() * (2001-1990) + 1990),
        client_id: headersObj.mid,
        seamless_login_enabled: '1',
        tos_version: 'row',
        force_sign_up_code: signupCode
    });
    const resp = await axios.post(
        'https://www.instagram.com/api/v1/web/accounts/web_create_ajax/',
        data.toString(),
        { headers: { ...headersObj.headers, referer: 'https://www.instagram.com/accounts/signup/username/' }, timeout: 30000 }
    );
    return { success: resp.status === 200 && resp.data.account_created === true, username, password };
}

// ---------- Telegram handlers (unchanged) ----------
bot.onText(/\/start/, (msg) => {
    bot.sendMessage(msg.chat.id, 'Welcome! Click the button below.', {
        reply_markup: { inline_keyboard: [[{ text: '➕ Create Account', callback_data: 'create' }]] }
    });
});

bot.on('callback_query', async (cb) => {
    await bot.answerCallbackQuery(cb.id);
    if (cb.data === 'create') {
        bot.sendMessage(cb.message.chat.id, 'Send your email address (e.g., youremail@gmail.com).');
        sessions.set(cb.from.id, { step: 'awaiting_email' });
    }
});

bot.onText(/\/cancel/, (msg) => {
    sessions.delete(msg.from.id);
    bot.sendMessage(msg.chat.id, 'Cancelled.');
});

bot.on('message', async (msg) => {
    if (!msg.text || msg.text.startsWith('/')) return;
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const session = sessions.get(userId);
    if (!session) return bot.sendMessage(chatId, 'Use /start first.');

    if (session.step === 'awaiting_email') {
        const email = msg.text.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bot.sendMessage(chatId, 'Invalid email.');
        bot.sendMessage(chatId, 'Connecting to Instagram...');
        try {
            const headers = await getInstagramHeaders();
            const sendResult = await sendVerifyEmail(headers, email);
            if (!sendResult.email_sent) throw new Error('Email not sent');
            sessions.set(userId, { step: 'awaiting_code', email, headers });
            bot.sendMessage(chatId, `Verification email sent to ${email}. Send me the 6-digit code.`);
        } catch (err) {
            bot.sendMessage(chatId, `Error: ${err.message}. Try again later.`);
        }
    } 
    else if (session.step === 'awaiting_code') {
        const code = msg.text.trim();
        if (!/^\d{6}$/.test(code)) return bot.sendMessage(chatId, 'Send 6-digit code.');
        const { email, headers } = session;
        try {
            const verify = await validateCode(headers, email, code);
            if (verify.status !== 'ok') return bot.sendMessage(chatId, 'Invalid code.');
            bot.sendMessage(chatId, '✅ Verified! Creating account...');
            const { success, username, password } = await createAccount(headers, email, verify.signup_code);
            if (success) {
                bot.sendMessage(chatId, `🎉 Success!\nEmail: ${email}\nUsername: ${username}\nPassword: ${password}`, { parse_mode: 'Markdown' });
            } else {
                bot.sendMessage(chatId, '❌ Creation failed (checkpoint/IP block).');
            }
            sessions.delete(userId);
        } catch (err) {
            bot.sendMessage(chatId, `Error: ${err.message}`);
        }
    }
});

console.log('Bot running on Render!');