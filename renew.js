const { chromium } = require('playwright');
const fs = require('fs');

if (!fs.existsSync('screenshots')) {
  fs.mkdirSync('screenshots');
}

const DEFAULT_SERVER_URL = 'https://freemchost.com/app/servers/ab711f87-b7d6-4af1-9223-73102d0b50f4?tab=manage';
const CONSOLE_URL = 'https://freemchost.com/app/servers/ab711f87-b7d6-4af1-9223-73102d0b50f4';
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

async function click60HoursDirect(page) {
  const cardLocator = page
    .locator('div, button, [role="button"], label')
    .filter({ hasText: /60\s*hours/i })
    .filter({ hasText: /discord boosted renewal|free/i });

  const count = await cardLocator.count();
  for (let i = count - 1; i >= 0; i--) {
    const loc = cardLocator.nth(i);
    if (!(await loc.isVisible().catch(() => false))) continue;
    const box = await loc.boundingBox().catch(() => null);
    if (!box || box.height > 320 || box.width < 150) continue;

    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await loc.click({ force: true, timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(400);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {});
    return true;
  }

  const textLoc = page.getByText(/60\s*hours/i).last();
  if (await textLoc.isVisible().catch(() => false)) {
    await textLoc.scrollIntoViewIfNeeded().catch(() => {});
    await textLoc.click({ force: true, timeout: 4000 }).catch(() => {});
    return true;
  }

  return false;
}

// 额外动作：进入控制面板并点击黄色 Online ... Reset 中的 Reset
async function clickConsoleOnlineReset(page) {
  try {
    console.log('🖥️ 正在进入控制面板:', CONSOLE_URL);
    await page.goto(CONSOLE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3500);
    await dismissPopupsIfPresent(page);

    const resetTarget = page.locator('button, a, span, div').filter({ hasText: /^reset$/i });
    const count = await resetTarget.count();
    for (let i = 0; i < count; i++) {
      const loc = resetTarget.nth(i);
      if (!(await loc.isVisible().catch(() => false))) continue;
      const parentText = (await loc.locator('xpath=ancestor::*[1]').innerText().catch(() => '')).toLowerCase();
      if (parentText.includes('online')) {
        await loc.scrollIntoViewIfNeeded().catch(() => {});
        await loc.click({ force: true, timeout: 4000 }).catch(() => {});
        console.log('🔄 已点击 Online 状态旁的黄色 Reset 按钮！');
        await page.waitForTimeout(1500);
        return;
      }
    }

    const fallback = page.getByText(/^reset$/i).first();
    if (await fallback.isVisible().catch(() => false)) {
      await fallback.click({ force: true, timeout: 4000 }).catch(() => {});
      console.log('🔄 已点击 Reset 按钮（兜底匹配）！');
      await page.waitForTimeout(1500);
    } else {
      console.log('⚠️ 控制面板中未找到 Reset 按钮');
    }
  } catch (err) {
    console.log('⚠️ 点击控制面板 Reset 时出错（已忽略）:', err.message);
  }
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

    const clicked60 = await click60HoursDirect(page);
    if (!clicked60) {
      throw new Error('弹窗中未找到 60 hours 续期选项');
    }
    console.log('👉 已尝试点击 60 hours 选项');

    await page.waitForTimeout(2500);
    const modalTextAfterClick = (await page.evaluate(() => document.body.innerText || '')).toLowerCase();
    const looksCooling =
      modalTextAfterClick.includes('cooldown') ||
      modalTextAfterClick.includes('already renewed') ||
      modalTextAfterClick.includes('46h before expiry') ||
      modalTextAfterClick.includes('come back later');

    await page.waitForTimeout(4500);

    const reloaded = await openServerPageStrict(page, serverPageUrl);
    if (reloaded) {
      await openBillingLifecycle(page);
    }
    const afterInfo = reloaded ? await getExpiryInfo(page) : { text: '未知', totalMinutes: -1 };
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
    } else {
      const msg =
        `⏳ <b>Freemchost 续期冷却中</b>\n` +
        `已尝试点击 60 hours，当前剩余时间未增加（可能为灰色冷却或未到生效窗口）。\n` +
        `续期前: <b>${beforeInfo.text}</b>\n` +
        `刷新后: <b>${afterInfo.text}</b>` +
        (looksCooling ? '\n提示: 检测到冷却/限制文案' : '');
      await sendTelegramMessage(tgToken, tgChatId, msg);
      await sendTelegramPhoto(tgToken, tgChatId, shotPath, '续期冷却中截图');
    }

    await clickConsoleOnlineReset(page);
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
