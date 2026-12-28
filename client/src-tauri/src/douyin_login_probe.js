(() => {
    const { hostname, protocol, port } = location;
    if (protocol !== 'https:' || port ||
        !(hostname === 'douyin.com' || hostname.endsWith('.douyin.com')) ||
        document.readyState === 'loading') return null;

    const loginPanel = '#login-pannel, [id^="login-full-panel-"], .douyin_login_iframe';
    const challenge = '#captcha_container, #captcha-verify-image, iframe[title*="安全验证"]';
    const dialog = '[role="dialog"], [aria-modal="true"], dialog[open]';
    const visible = element => element.getClientRects().length > 0 &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const securityPrompt = /安全验证|身份验证|登录异常|账号.{0,8}(?:存在风险|安全风险)|为(?:了)?(?:保证|保障)账号安全|访问太频繁|拖动滑块|请按顺序点击/;
    const scanPrompt = /扫码登录|二维码登录|请使用抖音(?:\s*app)?扫码|抖音.{0,16}扫一扫/i;
    let kind = 'none';

    for (const panel of document.querySelectorAll(`${loginPanel}, ${challenge}, ${dialog}`)) {
        if (!visible(panel)) continue;
        const frames = [...panel.querySelectorAll('iframe')].filter(visible);
        const documents = frames.map(frame => frame.contentDocument).filter(Boolean);
        if (panel.matches(challenge) || documents.some(doc =>
            [...doc.querySelectorAll(challenge)].some(visible))) {
            kind = 'security_verification';
            break;
        }
        const labels = [panel.getAttribute('aria-label'), panel.innerText?.slice(0, 3000)];
        for (const doc of documents) labels.push(doc.body?.innerText?.slice(0, 3000));
        if (labels.some(label => securityPrompt.test(label ?? ''))) {
            kind = 'security_verification';
            break;
        }
        if (labels.some(label => scanPrompt.test(label ?? ''))) {
            kind = 'qr_login';
        } else if (kind === 'none' && (panel.matches(loginPanel) ||
            labels.some(label => /(?:登录抖音|抖音登录|登录后继续使用抖音)/.test(label ?? '')))) {
            kind = 'login_type_unknown';
        }
    }

    // Return only a fixed category and whether the document has received user interaction.
    return [kind, navigator.userActivation.hasBeenActive];
})()
