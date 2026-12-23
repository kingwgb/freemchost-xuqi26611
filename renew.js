const { chromium } = require('playwright');
const fs = require('fs');

if (!fs.existsSync('screenshots')) {
  fs.mkdirSync('screenshots');
}

const DEFAULT_SERVER_URL = 'https://freemchost.com/app/servers/ab711f87-b7d6-4af1-9223-73102d0b50f4?tab=manage';
const SERVER_UUID = 'ab711f87-b7d6-4af1-9223-73102d0b50f4';

// Telegram 文字通知
async function sendTelegramMessage(botToken, chatId, text) {
  if (!botToken || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
    console.log('📢 TG 通知已发送！');
  } catch (err) {
    console.error('❌ TG 通知发送失败:', err.message);
  }
}

// Telegram 截图通知
async function sendTelegramPhoto(botToken, chatId, imagePath, caption) {
  if (!botToken || !chatId || !fs.existsSync(imagePath)) return;
  try {
    const formData = new FormData();
    formData.append('chat_id', chatId);
    formData.append('caption', (caption || '').slice(0, 1000));
    const fileBuffer = fs.readFileSync(imagePath);
    formData.append('photo', new Blob([fileBuffer], { type: 'image/png' }), 'result.png');
    await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
      method: 'POST',
      body: formData
    });
    console.log('📸 TG 截图已推送！');
  } catch (err) {
    console.error('❌ TG 截图发送失败:', err.message);
  }
}

// 清理非续费干扰弹窗（保护 Keep your server online / 60 hours 续期弹窗）
async function dismissPopupsIfPresent(page) {
  try {
    await page.evaluate(() => {
      // 1. 优先点击非续费弹窗里的跳过/拒绝按钮，让前端框架正常卸载遮罩
      const btns = Array.from(document.querySelectorAll('button, a, div[role="button"]'));
      for (const btn of btns) {
        const txt = (btn.textContent || '').trim().toLowerCase();
        const modal = btn.closest('[role="dialog"], .fixed, [class*="modal"], [class*="dialog"]');
        const modalText = (modal?.innerText || '').toLowerCase();

        // 绝不碰续期弹窗
        if (
          modalText.includes('keep your server online') ||
          modalText.includes('60 hours') ||
          modalText.includes('336 hours') ||
          modalText.includes('168 hours')
        ) {
          continue;
        }

        if (['maybe later', 'reject all', 'accept all', 'i need help', 'not now'].includes(txt)) {
          try { btn.click(); } catch (_) {}
        }
      }

      // 2. 点击非续费弹窗右上角的关闭叉号
      const closes = Array.from(document.querySelectorAll('button, [aria-label*="close" i], [aria-label*="dismiss" i]'));
      for (const el of closes) {
        const modal = el.closest('[role="dialog"], .fixed, [class*="modal"], [class*="dialog"]');
        const modalText = (modal?.innerText || '').toLowerCase();
        if (
          modalText.includes('keep your server online') ||
          modalText.includes('60 hours') ||
          modalText.includes('336 hours')
        ) {
          continue;
        }
        const txt = (el.textContent || '').trim();
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        if (txt === '×' || txt === '✕' || txt === 'x' || aria.includes('close') || aria.includes('dismiss')) {
          try { el.click(); } catch (_) {}
        }
      }
    });
  } catch (_) {}
  await page.waitForTimeout(400);
}

// 精准提取 TIME UNTIL EXPIRY（适配 02 D / 10 H / 07 M / 17 S 新版卡片）
async function getExpiryInfo(page) {
  return page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find(
      el => el.children.length === 0 && (el.textContent || '').trim().toUpperCase() === 'TIME UNTIL EXPIRY'
    );

    let cardText = '';
    if (label) {
      let cur = label.parentElement;
      for (let i = 0; i < 4 && cur; i++) {
        const t = cur.innerText || '';
        if (/\b\d{1,2}\s*[\r\n\s]+D\b/i.test(t) && /\b\d{1,2}\s*[\r\n\s]+H\b/i.test(t)) {
          cardText = t;
          break;
        }
        cur = cur.parentElement;
      }
    }

    const src = cardText || '';
    if (!src) {
      return { text: '未知', totalMinutes: -1 };
    }

    const dM = src.match(/(\d{1,3})\s*[\r\n]+\s*D(?:\s|$|[\r\n])/i) || src.match(/\b(\d{1,3})\s*d\b/i);
    const hM = src.match(/(\d{1,3})\s*[\r\n]+\s*H(?:\s|$|[\r\n])/i) || src.match(/\b(\d{1,3})\s*h\b/i);
    const mM = src.match(/(\d{1,3})\s*[\r\n]+\s*M(?:\s|$|[\r\n])/i) || src.match(/\b(\d{1,3})\s*m\b/i);

    if (!dM && !hM) {
      return { text: '未知', totalMinutes: -1 };
    }

    const d = dM ? parseInt(dM[1], 10) : 0;
    const h = hM ? parseInt(hM[1], 10) : 0;
    const m = mM ? parseInt(mM[1], 10) : 0;

    return {
      text: `${d}天 ${h}小时 ${m}分钟`,
      totalMinutes: d * 24 * 60 + h * 60 + m
    };
  });
}

// 确保进入 Billing & lifecycle 视图
async function ensureBillingTab(page) {
  const hasRenew = await page.getByText(/renew now/i).first().isVisible().catch(() => false);
  if (hasRenew) return;

  const billingLocator = page
    .locator('a, button, [role="tab"], [role="button"]')
    .filter({ hasText: /billing/i })
    .first();

  if (await billingLocator.count()) {
    await billingLocator.click({ force: true }).catch(() => {});
    await page.waitForTimeout(1500);
  }
}

// 加载目标服务器页面（内置 Couldn't load this server 重试 + 列表卡片兜底）
async function openServerPageWithRetry(page, serverPageUrl) {
  console.log('📂 访问目标服务器页面:', serverPageUrl);
  await page.goto(serverPageUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

  for (let retry = 0; retry < 3; retry++) {
    await page.waitForTimeout(3000);
    await dismissPopupsIfPresent(page);

    const state = await page.evaluate(() => {
      const t = (document.body.innerText || '').toLowerCase();
      return {
        failed: t.includes("couldn't load this server") || t.includes('use of vpns is not permitted'),
        ready: t.includes('billing') || t.includes('renew now') || t.includes('time until expiry')
      };
    });

    if (state.ready && !state.failed) {
      return true;
    }

    console.log(`⚠️ 页面未正常加载（第 ${retry + 1}/3 次），清理弹窗后刷新重试...`);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  }

  // 兜底：回到 /app 通过服务器卡片点击进入
  console.log('🔄 尝试回到 /app 通过服务器卡片进入...');
  await page.goto('https://freemchost.com/app', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(2500);
  await dismissPopupsIfPresent(page);

  const uuidLink = page.locator(`a[href*="${SERVER_UUID}"]`).first();
  if (await uuidLink.count()) {
    await uuidLink.click({ force: true });
    await page.waitForTimeout(3500);
    await dismissPopupsIfPresent(page);
    return true;
  }

  const firstLink = page.locator('a[href*="/app/servers/"]').first();
  if (await firstLink.count()) {
    await firstLink.click({ force: true });
    await page.waitForTimeout(3500);
    await dismissPopupsIfPresent(page);
    return true;
  }

  return false;
}

(async () => {
  const email = process.env.FREE_EMAIL;
  const password = process.env.FREE_PASSWORD;
  const serverPageUrl = (process.env.SERVER_PAGE_URL || DEFAULT_SERVER_URL).trim();
  const proxyUrl = process.env.PROXY_URL;
  const tgToken = process.env.TG_BOT_TOKEN;
  const tgChatId = process.env.TG_CHAT_ID;

  console.log('🚀 正在启动伪装浏览器...');
  const launchOptions = {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1920,1080'
    ]
  };
  if (proxyUrl) {
    console.log(`🌐 正在初始化代理网络: ${proxyUrl}`);
    launchOptions.proxy = { server: proxyUrl };
  }

  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    locale: 'en-US'
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  const page = await context.newPage();

  try {
    console.log('🚀 打开登录页...');
    await page.goto('https://freemchost.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(1500);
    await page.fill('input[type="email"], input[name="email"]', email);
    await page.fill('input[type="password"], input[name="password"]', password);

    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}),
      page.click('button[type="submit"]')
    ]);
    await page.waitForTimeout(3000);
    console.log('✅ 登录完成，当前 URL:', page.url());

    await openServerPageWithRetry(page, serverPageUrl);

    for (let i = 0; i < 3; i++) {
      await dismissPopupsIfPresent(page);
      await ensureBillingTab(page);
      if (await page.getByText(/renew now/i).first().isVisible().catch(() => false)) break;
      await page.waitForTimeout(1500);
    }

    const beforeInfo = await getExpiryInfo(page);
    console.log(`📌 续期前剩余时间: ${beforeInfo.text}`);

    // 若页面依然报错加载失败，直接退出并推送截图
    const pageFailed = await page.evaluate(() =>
      (document.body.innerText || '').toLowerCase().includes("couldn't load this server")
    );
    if (pageFailed) {
      throw new Error("页面持续显示 Couldn't load this server（请检查当前代理节点 NODE_LINK 是否被风控）");
    }

    const renewBtn = page.getByRole('button', { name: /renew now/i }).first();
    if (await renewBtn.count()) {
      await renewBtn.scrollIntoViewIfNeeded().catch(() => {});
      await renewBtn.click({ force: true });
    } else {
      await page.getByText(/renew now/i).first().click({ force: true });
    }
    console.log('👉 已点击 Renew now');
    await page.waitForTimeout(2000);

    const bodyTextAfterOpen = (await page.evaluate(() => document.body.innerText || '')).toLowerCase();
    const isLocked = bodyTextAfterOpen.includes('46h before expiry') || bodyTextAfterOpen.includes('come back later');

    // 尝试点击 60 hours 选项
    const option60 = page.locator('button, [role="button"], label, div').filter({ hasText: /60\s*hours/i }).last();
    let clicked60 = false;
    if (await option60.count()) {
      await option60.scrollIntoViewIfNeeded().catch(() => {});
      await option60.click({ force: true }).catch(() => {});
      clicked60 = true;
      console.log('👉 已点击 60 hours 选项');
    }

    // 若弹窗有独立确认/提交按钮，一并触发
    const confirmBtn = page
      .locator('button')
      .filter({ hasText: /^(confirm|renew|claim|activate|continue|submit)(\s+now)?$/i })
      .last();
    if (await confirmBtn.isVisible().catch(() => false)) {
      await confirmBtn.click({ force: true }).catch(() => {});
      console.log('👉 已点击弹窗确认按钮');
    }

    await page.waitForTimeout(5000);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(3000);
    await dismissPopupsIfPresent(page);
    await ensureBillingTab(page);

    const afterInfo = await getExpiryInfo(page);
    console.log(`📌 续期后剩余时间: ${afterInfo.text}`);

    const shotPath = 'screenshots/renew_result.png';
    await page.screenshot({ path: shotPath, fullPage: true });

    const increased =
      beforeInfo.totalMinutes >= 0 &&
      afterInfo.totalMinutes >= 0 &&
      afterInfo.totalMinutes - beforeInfo.totalMinutes >= 30 * 60;

    if (increased) {
      const msg = `🎉 <b>Freemchost 续期成功！</b>\n续期前: <b>${beforeInfo.text}</b>\n续期后: <b>${afterInfo.text}</b>`;
      await sendTelegramMessage(tgToken, tgChatId, msg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '续期成功截图');
    } else if (isLocked || (beforeInfo.totalMinutes >= 0 && beforeInfo.totalMinutes > 46 * 60)) {
      const msg =
        `⏳ <b>Freemchost 尚未到续期时间</b>\n` +
        `免费续期需在到期前 46 小时内。\n` +
        `当前剩余: <b>${afterInfo.text !== '未知' ? afterInfo.text : beforeInfo.text}</b>\n` +
        `60h 点击尝试: ${clicked60 ? '已执行' : '未找到'}`;
      await sendTelegramMessage(tgToken, tgChatId, msg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '当前状态截图');
    } else {
      const errMsg =
        `⚠️ <b>Freemchost 续期未生效</b>\n` +
        `续期前: <b>${beforeInfo.text}</b>\n` +
        `刷新后: <b>${afterInfo.text}</b>\n` +
        `60h 点击尝试: ${clicked60 ? '已执行' : '未找到'}`;
      await sendTelegramMessage(tgToken, tgChatId, errMsg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '续期未生效截图');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('❌ 执行失败:', err.message);
    const errShot = 'screenshots/renew_error.png';
    await page.screenshot({ path: errShot, fullPage: true }).catch(() => {});
    await sendTelegramMessage(tgToken, tgChatId, `⚠️ Freemchost 执行失败: ${err.message}`);
    await sendTelegramPhoto(tgToken, tgChatId, errShot, `失败截图: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
    console.log('🏁 浏览器已关闭。');
  }
})();
