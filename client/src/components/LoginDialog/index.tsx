// 提供荔剪的可选登录弹窗，跳过登录后可继续在本机剪辑。
import { Button, Form, FormDialog, Input } from '@/components/ui';
import { BusyButton } from '@/components/Loading';
import type { AppController } from '@/hooks/useAppController';
import { useEffect, useState } from 'react';
import './style.css';

export default function LoginDialog({
  app,
  skip,
  phoneVerification,
  hidden = false,
}: {
  app: AppController;
  skip: () => void;
  phoneVerification?: { phone: string; submit: () => Promise<void> };
  hidden?: boolean;
}) {
  const [signingIn, setSigningIn] = useState(false);
  const verificationPhone = phoneVerification?.phone;
  useEffect(() => {
    if (app.loginOpen) {
      app.setNotice('');
      app.setError('');
    }
  }, [app.loginOpen]);
  if (!app.loginOpen || hidden) return null;
  return (
    <FormDialog
      trackChanges={false}
      title={verificationPhone ? '验证登录' : '登录（可选）'}
      size={verificationPhone ? 'compact' : 'wide'}
      className={verificationPhone ? undefined : 'login-dialog'}
      closeDisabled={Boolean(verificationPhone) && signingIn}
      onClose={() => app.setLoginOpen(false)}
    >
      <div className={verificationPhone ? undefined : 'login-body'}>
        {!verificationPhone && (
          <div className="login-hero">
            <img src="/lycheecut.png" alt="" />
            <div>
              <h1>LycheeCut（荔剪）</h1>
              <p>在本机剪辑视频，预览 AI 建议后再决定是否应用。</p>
            </div>
          </div>
        )}
        <section className={verificationPhone ? undefined : 'login-form-area'}>
          <Form
            className={verificationPhone ? undefined : 'login-form'}
            onSubmit={(e) => {
              e.preventDefault();
              setSigningIn(true);
              void app.run(phoneVerification?.submit || app.signIn).finally(() => setSigningIn(false));
            }}
          >
            {!verificationPhone && (
              <>
                <img className="login-logo" src="/lycheecut.png" alt="" />

                <p>登录功能预留给后续账号系统接入。</p>
              </>
            )}
            <label>
              手机号
              <Input
                autoFocus={!verificationPhone}
                autoComplete="tel"
                inputMode="tel"
                maxLength={11}
                value={verificationPhone ?? app.phone}
                readOnly={Boolean(verificationPhone)}
                onChange={(e) => app.setPhone(e.target.value)}
                placeholder="请输入手机号"
              />
            </label>
            <label>
              验证码
              <div className="code-row">
                <Input
                  autoFocus={Boolean(verificationPhone)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={app.code}
                  onChange={(e) => app.setCode(e.target.value)}
                  placeholder="6 位验证码"
                />
                <BusyButton
                  type="button"
                  className="button secondary"
                  disabled={
                    app.busy ||
                    !/^1[3-9]\d{9}$/.test(app.phone) ||
                    app.codeWait > 0 ||
                    !app.serverConfig ||
                    app.serverConfig.sms_available === false
                  }
                  onClick={() => app.run(app.sendCode)}
                >
                  {app.codeWait ? `${app.codeWait} 秒后重发` : '获取验证码'}
                </BusyButton>
              </div>
            </label>
            <BusyButton
              className="button primary full"
              type="submit"
              busy={signingIn}
              disabled={app.busy || !app.phone || !app.code || !app.serverConfig}
            >
              {verificationPhone ? '验证' : '登录'}
            </BusyButton>
            <Button
              type="button"
              className="text-button"
              disabled={Boolean(verificationPhone) && signingIn}
              onClick={() => {
                app.setLoginOpen(false);
                if (!verificationPhone) skip();
              }}
            >
              {verificationPhone ? '取消' : '跳过，先用本地剪辑'}
            </Button>
            <div
              className={`notice ${app.error ? 'err' : app.notice ? 'ok' : 'neutral'}`}
              role={app.error ? 'alert' : 'status'}
            >
              {app.error ||
                app.notice ||
                (!app.serverConfig
                  ? '接口未连接，请在设置中检查地址'
                  : app.serverConfig.dev_auth || app.serverConfig.sms_mode === 'development'
                    ? '当前为开发模式，请使用本地配置的验证码。'
                    : app.serverConfig.sms_available === false
                      ? '短信服务尚未配置，请联系管理员。'
                      : verificationPhone
                        ? '请获取并输入 6 位验证码。'
                        : '请输入手机号并获取验证码。')}
            </div>
          </Form>
        </section>
      </div>
    </FormDialog>
  );
}
