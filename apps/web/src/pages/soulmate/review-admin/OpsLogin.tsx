import { IconLock, IconUser } from "@douyinfe/semi-icons";
import { Banner, Button, Input, Tag, Typography } from "@douyinfe/semi-ui-19";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useCloudAction } from "../use-cloud-action";

const { Text } = Typography;

export function OpsLogin({ onLogin }: { onLogin: () => Promise<void> }) {
  const { t } = useLingui();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const loginAction = useCloudAction("ops-login", setError);
  const busy = loginAction.pending;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !username.trim() || !password) return;
    setError("");
    loginAction.run(async (client) => {
      await client.login(username.trim(), password);
      setPassword("");
      await onLogin();
    });
  };

  return (
    <div className="dc-login-page">
      <header className="dc-login-topbar">
        <div className="dc-brand">
          <span className="dc-brand-mark" aria-hidden="true">
            安
          </span>
          <div className="dc-brand-title">
            <strong>{t`安家运营工作台`}</strong>
            <span>{t`审核与风控服务平台`}</span>
          </div>
        </div>
        <Tag color="grey" type="light" shape="circle">
          {t`内部运营入口`}
        </Tag>
      </header>

      <main className="dc-login-main">
        <section className="dc-login-card">
          <h1>{t`运营账号登录`}</h1>
          <p className="dc-login-sub">{t`请使用已授权的运营审核账号登录工作台`}</p>

          {error && (
            <div style={{ marginBottom: 16 }}>
              <Banner type="danger" description={error} closeIcon={null} />
            </div>
          )}

          <form onSubmit={submit} className="dc-stack">
            <div>
              <label
                htmlFor="sm-login-username"
                style={{ display: "block", fontSize: 13, fontWeight: 500, marginBottom: 6 }}
              >
                {t`账号`}
              </label>
              <Input
                id="sm-login-username"
                size="large"
                prefix={<IconUser />}
                autoComplete="username"
                placeholder={t`请输入运营账号`}
                value={username}
                onChange={(v) => setUsername(v)}
                disabled={busy}
              />
            </div>

            <div>
              <label
                htmlFor="sm-login-password"
                style={{ display: "block", fontSize: 13, fontWeight: 500, marginBottom: 6 }}
              >
                {t`密码`}
              </label>
              <Input
                id="sm-login-password"
                size="large"
                mode="password"
                prefix={<IconLock />}
                autoComplete="current-password"
                placeholder={t`请输入登录密码`}
                value={password}
                onChange={(v) => setPassword(v)}
                disabled={busy}
              />
            </div>

            <Button
              htmlType="submit"
              theme="solid"
              type="primary"
              size="large"
              block
              loading={busy}
              disabled={!username.trim() || !password}
              style={{ marginTop: 4, height: 42, fontWeight: 600 }}
            >
              {t`登录工作台`}
            </Button>

            <Text type="tertiary" size="small" style={{ textAlign: "center", display: "block" }}>
              {t`账号开通与审核权限调整，请联系平台管理员。`}
            </Text>
          </form>
        </section>
      </main>
    </div>
  );
}
