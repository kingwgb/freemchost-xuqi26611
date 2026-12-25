const { chromium } = require('playwright');
const fs = require('fs');

if (!fs.existsSync('screenshots')) {
  fs.mkdirSync('screenshots');
}

const DEFAULT_SERVER_URL = 'https://freemchost.com/app/servers/ab711f87-b7d6-4af1-9223-73102d0b50f4?tab=manage';
const SERVER_UUID = 'ab711f87-b7d6-4af1-9223-73102d0b50f4';

async function sendTelegramMessage(botToken, chatId, text) {
  if (!botToken || !chatId) return;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
        signal: AbortSignal.timeout(15000)
      });
      if (res.ok) {
        console.log('📢 TG 通知已发送！');
        return;
      }
    } catch (err) {
      if (i === 1) console.error('❌ TG 通知发送失败:', err.message);
    }
  }
}

async function sendTelegramPhoto(botToken, chatId, imagePath, caption) {
  if (!botToken || !chatId || !fs.existsSync(imagePath)) return;
  for (let i = 0; i < 2; i++) {
    try {
      const formData = new FormData();
      formData.append('chat_id', chatId);
      formData.append('caption', (caption || '').slice(0, 1000));
      const fileBuffer = fs.readFileSync(imagePath);
      formData.append('photo', new Blob([fileBuffer], { type: 'image/png' }), 'result.png');
      const res = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(25000)
      });
      if (res.ok) {
        console.log('📸 TG 截图已推送！');
        return;
      }
    } catch (err) {
      if (i === 1) console.error('❌ TG 截图发送失败:', err.message);
    }
  }
}

async function dismissPopupsIfPresent(page) {
  for (let round = 0; round < 2; round++) {
    try {
      const maybeLater = page.locator('button, a, [role="button"]').filter({ hasText: /^maybe later$/i });
      const count = await maybeLater.count();
      for (let i = 0; i < count; i++) {
        const loc = maybeLater.nth(i);
        const modalText = (
          await loc
            .locator('xpath=ancestor::*[contains(@class,"modal") or @role="dialog" or contains(@class,"fixed")][1]')
            .innerText()
            .catch(() => '')
        ).toLowerCase();
        if (modalText.includes('keep your server online') || modalText.includes('60 hours')) continue;
        if (await loc.isVisible().catch(() => false)) {
          await loc.click({ force: true, timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(300);
        }
      }

      await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button, a, div[role="button"]'));
        for (const btn of btns) {
          const txt = (btn.textContent || '').trim().toLowerCase();
          const modal = btn.closest('[role="dialog"], .fixed, [class*="modal"], [class*="dialog"]');
          const modalText = (modal?.innerText || '').toLowerCase();
          if (modalText.includes('keep your server online') || modalText.includes('60 hours') || modalText.includes('336 hours')) {
            continue;
          }
          if (['reject all', 'accept all', 'i need help', 'not now'].includes(txt)) {
            try { btn.click(); } catch (_) {}
          }
        }
      });

      await page.keyboard.press('Escape').catch(() => {});
    } catch (_) {}
    await page.waitForTimeout(400);
  }
}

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

    if (!cardText) {
      return { text: '未知', totalMinutes: -1 };
    }

    const dM = cardText.match(/(\d{1,3})\s*[\r\n]+\s*D(?:\s|$|[\r\n])/i) || cardText.match(/\b(\d{1,3})\s*d\b/i);
    const hM = cardText.match(/(\d{1,3})\s*[\r\n]+\s*H(?:\s|$|[\r\n])/i) || cardText.match(/\b(\d{1,3})\s*h\b/i);
    const mM = cardText.match(/(\d{1,3})\s*[\r\n]+\s*M(?:\s|$|[\r\n])/i) || cardText.match(/\b(\d{1,3})\s*m\b/i);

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

async function openBillingLifecycle(page) {
  for (let i = 0; i < 3; i++) {
    await dismissPopupsIfPresent(page);
    const renewVisible = await page.getByRole('button', { name: /renew now/i }).first().isVisible().catch(() => false);
    if (renewVisible) return true;

    const billingLink = page.locator('a, button, [role="button"]').filter({ hasText: /billing\s*&\s*lifecycle|billing/i }).first();
    if (await billingLink.count()) {
      await billingLink.scrollIntoViewIfNeeded().catch(() => {});
      await billingLink.click({ force: true, timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(2000);
    } else {
      await page.waitForTimeout(1500);
    }
  }
  return page.getByRole('button', { name: /renew now/i }).first().isVisible().catch(() => false);
}

async function isOnServerPage(page) {
  return page.evaluate((uuid) => {
    const urlOk = location.href.includes(uuid) && !location.pathname.includes('/store');
    const body = (document.body.innerText || '').toLowerCase();
    const failed = body.includes("couldn't load this server") || body.includes('use of vpns is not permitted');
    const hasServerUi =
      body.includes('billing & lifecycle') ||
      body.includes('console') ||
      body.includes('renew now') ||
      body.includes('time until expiry');
    return urlOk && hasServerUi && !failed;
  }, SERVER_UUID);
}

async function openServerPageStrict(page, serverPageUrl) {
  for (let retry = 0; retry < 4; retry++) {
    console.log(`📂 访问目标服务器页面（第 ${retry + 1}/4 次）: ${serverPageUrl}`);
    await page.goto(serverPageUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3500);
    await dismissPopupsIfPresent(page);

    if (await isOnServerPage(page)) {
      return true;
    }
    await page.waitForTimeout(2000);
  }

  console.log('🔄 尝试从 /app 列表进入目标服务器...');
  await page.goto('https://freemchost.com/app', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  await dismissPopupsIfPresent(page);

  const uuidLink = page.locator(`a[href*="${SERVER_UUID}"]`).first();
  if (await uuidLink.count()) {
    await uuidLink.click({ force: true });
    await page.waitForTimeout(3500);
    await dismissPopupsIfPresent(page);
    if (await isOnServerPage(page)) {
      return true;
    }
  }

  return false;
}

// 检查 60 hours 是否为灰色/冷却禁用状态；若可用则点击
async function handle60HoursInModal(page) {
  return page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('div, button, [role="button"], label'));
    const card = all.find(el => {
      const txt = (el.innerText || '').toLowerCase();
      return (
        txt.includes('60 hours') &&
        (txt.includes('discord boosted renewal') || txt.includes('free')) &&
        el.offsetParent !== null &&
        el.getBoundingClientRect().height < 280
      );
    }) || all.find(el => {
      const txt = (el.textContent || '').trim().toLowerCase();
      return txt === '60 hours' && el.offsetParent !== null;
    });

    if (!card) {
      return { found: false, disabled: false, clicked: false, reason: '未找到 60 hours 选项' };
    }

    const target = card.closest('button, [role="button"]') || card;
    const style = window.getComputedStyle(target);
    const cls = `${target.className || ''} ${card.className || ''}`.toLowerCase();
    const ariaDisabled = target.getAttribute('aria-disabled') === 'true' || card.getAttribute('aria-disabled') === 'true';
    const isDisabledAttr = Boolean(target.disabled);
    const opacity = parseFloat(style.opacity || '1');
    const isGrayByStyle =
      style.pointerEvents === 'none' ||
      style.cursor === 'not-allowed' ||
      opacity < 0.7 ||
      /\b(disabled|opacity-40|opacity-50|cursor-not-allowed|pointer-events-none|grayscale)\b/.test(cls);

    const modalText = (target.closest('[role="dialog"], .fixed, [class*="modal"]')?.innerText || '').toLowerCase();
    const hasCooldownHint =
      modalText.includes('cooldown') ||
      modalText.includes('46h before expiry') ||
      modalText.includes('already renewed') ||
      modalText.includes('come back later');

    const isDisabled = isDisabledAttr || ariaDisabled || isGrayByStyle || hasCooldownHint;

    if (isDisabled) {
      return { found: true, disabled: true, clicked: false, reason: '60 hours 处于灰色/冷却状态' };
    }

    target.scrollIntoView({ block: 'center' });
    target.click();
    return { found: true, disabled: false, clicked: true, reason: '已点击 60 hours' };
  });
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

    const loaded = await openServerPageStrict(page, serverPageUrl);
    if (!loaded) {
      throw new Error('未能进入服务器页面');
    }

    const billingReady = await openBillingLifecycle(page);
    if (!billingReady) {
      throw new Error('未能切换到 Billing & lifecycle 或未找到 Renew now 按钮');
    }

    const beforeInfo = await getExpiryInfo(page);
    console.log(`📌 续期前剩余时间: ${beforeInfo.text}`);

    const renewBtn = page.getByRole('button', { name: /renew now/i }).first();
    await renewBtn.scrollIntoViewIfNeeded().catch(() => {});
    await renewBtn.click({ force: true, timeout: 10000 });
    console.log('👉 已点击 Renew now');
    await page.waitForTimeout(2500);

    const modalVisible = await page.getByText(/keep your server online/i).first().isVisible().catch(() => false);
    if (!modalVisible) {
      throw new Error('点击 Renew now 后未出现 Keep your server online 续期弹窗');
    }

    const optionState = await handle60HoursInModal(page);
    console.log('📋 60 hours 状态:', optionState.reason);

    const shotPath = 'screenshots/renew_result.png';

    // 1. 60 hours 为灰色/冷却中 -> 正常结束，不报错
    if (optionState.disabled || !optionState.found) {
      await page.screenshot({ path: shotPath, fullPage: true });
      const msg =
        `⏳ <b>Freemchost 续期冷却中</b>\n` +
        `60 hours 选项当前不可点击（已续期过或尚未开放），等待下次可点击即可。\n` +
        `当前剩余: <b>${beforeInfo.text}</b>`;
      await sendTelegramMessage(tgToken, tgChatId, msg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '续期冷却中截图');
      return;
    }

    await page.waitForTimeout(5000);

    const reloaded = await openServerPageStrict(page, serverPageUrl);
    if (reloaded) {
      await openBillingLifecycle(page);
    }
    const afterInfo = reloaded ? await getExpiryInfo(page) : { text: '未知', totalMinutes: -1 };
    console.log(`📌 续期后剩余时间: ${afterInfo.text}`);

    await page.screenshot({ path: shotPath, fullPage: true });

    const increased =
      beforeInfo.totalMinutes >= 0 &&
      afterInfo.totalMinutes >= 0 &&
      afterInfo.totalMinutes - beforeInfo.totalMinutes >= 30 * 60;

    if (increased) {
      const msg = `🎉 <b>Freemchost 续期成功！</b>\n续期前: <b>${beforeInfo.text}</b>\n续期后: <b>${afterInfo.text}</b>`;
      await sendTelegramMessage(tgToken, tgChatId, msg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '续期成功截图');
    } else {
      // 刷新后时间未增加，视为冷却/未到窗口，正常结束
      const msg =
        `⏳ <b>Freemchost 续期冷却中（时间未增加）</b>\n` +
        `续期前: <b>${beforeInfo.text}</b>\n` +
        `刷新后: <b>${afterInfo.text}</b>`;
      await sendTelegramMessage(tgToken, tgChatId, msg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '续期冷却中截图');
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
