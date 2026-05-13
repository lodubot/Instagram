const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const faker = require('faker');

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
    console.error('BOT_TOKEN environment variable not set');
    process.exit(1);
}
const bot = new TelegramBot(BOT_TOKEN, { polling: true });
const sessions = new Map();

// ---------- FALLBACK COOKIES (get fresh ones from your browser) ----------
// Visit instagram.com, open DevTools → Application → Cookies → copy values
// Replace these with your own if the dynamic fetch fails.
const FALLBACK = {
    datr: '4B8eZx2yP5tR7u',        // temporary (valid for 48h)
    csrftoken: 'DaEtpOZPLuCNwaliaa-mn8',
    mid: 'agP9XwABAAHoES4PBjGu0HpjVAYb',
    appId: '936619743392459',
    rollout: '1000'
};

// ---------- Helper to simulate a real browser ----------
const getHeaders = (userAgent, cookie = '') => ({
    'User-Agent': userAgent,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Cache-Control': 'max-age=0',
    ...(cookie && { Cookie: cookie })
});

const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36'
];

async function getFreshDatrFromFacebook() {
    const userAgent = USER_AGENTS[0];
    const resp = await axios.get('https://www.facebook.com/', {
        headers: getHeaders(userAgent),
        maxRedirects: 0,  // don't follow redirects, just get the first response
        validateStatus: status => status === 302 || status === 200
    });
    const setCookie = resp.headers['set-cookie'] || [];
    for (const c of setCookie) {
        if (c.startsWith('datr=')) {
            return c.split(';')[0].split('=')[1];
        }
    }
    // Fallback: extract from HTML
    const match = resp.data.match(/\["_js_datr","([^"]+)"/);
    if (match) return match[1];
    throw new Error('No datr from Facebook');
}

async function getInstagramHeaders() {
    // Try dynamic fetch with a realistic flow
    for (let attempt = 0; attempt < 3; attempt++) {
        const userAgent = USER_AGENTS[attempt % USER_AGENTS.length];
        const session = axios.create({ timeout: 30000, maxRedirects: 5 });
        
        try {
            // Step 1: Get a fresh datr from Facebook
            const datr = await getFreshDatrFromFacebook();
            
            // Step 2: Use that datr to visit Instagram
            const cookie = `datr=${datr};`;
            const instaResp = await session.get('https://www.instagram.com/', {
                headers: getHeaders(userAgent, cookie)
            });
            
            // Extract set-cookies from Instagram response
            const setCookie = instaResp.headers['set-cookie'] || [];
            const cookies = {};
            setCookie.forEach(c => {
                const [pair] = c.split(';');
                const [key, val] = pair.split('=');
                if (key && val) cookies[key.trim()] = val.trim();
            });
            
            const csrftoken = cookies.csrftoken;
            const mid = cookies.mid;
            if (csrftoken && mid) {
                // Also get app_id and rollout
                const html = instaResp.data;
                const appIdMatch = html.match(/APP_ID":"([^"]+)"/);
                const rolloutMatch = html.match(/rollout_hash":"([^"]+)"/);
                const appId = appIdMatch ? appIdMatch[1] : FALLBACK.appId;
                const rollout = rolloutMatch ? rolloutMatch[1] : FALLBACK.rollout;
                
                const fullCookie = `dpr=3; csrftoken=${csrftoken}; mid=${mid}; ig_nrcb=1; datr=${datr}`;
                return {
                    headers: {
                        'authority': 'www.instagram.com',
                        'accept': '*/*',
                        'accept-language': 'en-US,en;q=0.9',
                        'content-type': 'application/x-www-form-urlencoded',
                        'cookie': fullCookie,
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
        } catch (err) {
            console.log(`Attempt ${attempt+1} failed: ${err.message}`);
        }
    }
    
    // ---------- FALLBACK: use hardcoded cookies if provided ----------
    if (FALLBACK.datr && FALLBACK.datr !== 'YOUR_FALLBACK_DATR_HERE' &&
        FALLBACK.csrftoken && FALLBACK.csrftoken !== 'YOUR_FALLBACK_CSRFTOKEN_HERE') {
        console.log('Using fallback hardcoded cookies');
        const fullCookie = `dpr=3; csrftoken=${FALLBACK.csrftoken}; mid=${FALLBACK.mid}; ig_nrcb=1; datr=${FALLBACK.datr}`;
        return {
            headers: {
                'authority': 'www.instagram.com',
                'accept': '*/*',
                'accept-language': 'en-US,en;q=0.9',
                'content-type': 'application/x-www-form-urlencoded',
                'cookie': fullCookie,
                'origin': 'https://www.instagram.com',
                'referer': 'https://www.instagram.com/accounts/signup/email/',
                'user-agent': USER_AGENTS[0],
                'x-csrftoken': FALLBACK.csrftoken,
                'x-ig-app-id': FALLBACK.appId,
                'x-instagram-ajax': FALLBACK.rollout,
                'x-requested-with': 'XMLHttpRequest'
            },
            csrftoken: FALLBACK.csrftoken,
            mid: FALLBACK.mid,
            datr: FALLBACK.datr
        };
    }
    
    throw new Error('Missing cookies. Could not obtain Instagram headers even with fallback.');
}

// ---------- Rest of the Instagram API (unchanged) ----------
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

// ---------- Telegram bot handlers (unchanged) ----------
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
            console.error(err);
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
                const fs = require('fs');
                fs.appendFileSync('accounts.txt', `${email} | ${username} | ${password}\n`);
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