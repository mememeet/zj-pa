import type { Messages } from "@lingui/core";
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { MarkdownLinkPromptProvider } from "@rakazo/chat-ui/web";
import { messages } from "@rakazo/i18n/locales/zh-CN/messages.po";
import { InputRevealLabelsProvider, KitLabelsProvider } from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MarkdownChrome } from "../../components/messages/markdown-copy";
import { ReviewAdmin } from "./ReviewAdmin";
import { Soulmate } from "./Soulmate";
import "../../styles.css";
import "./soulmate.css";
import "./detail-panels.css";

const i18n = setupI18n({ locale: "zh-CN", messages: { "zh-CN": messages as Messages } });
const queryClient = new QueryClient();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider i18n={i18n}>
      <KitLabelsProvider close="关闭" loading="加载中">
        <InputRevealLabelsProvider show="显示密码" hide="隐藏密码">
          <QueryClientProvider client={queryClient}>
            <MarkdownChrome>
              <MarkdownLinkPromptProvider
                copy={{
                  title: "打开外部链接？",
                  cancel: "取消",
                  open: "打开",
                  alwaysOpen: (site) => `始终打开 ${site}`,
                }}
              >
                {location.pathname.startsWith("/admin/soulmate/") ? <ReviewAdmin /> : <Soulmate />}
              </MarkdownLinkPromptProvider>
            </MarkdownChrome>
          </QueryClientProvider>
        </InputRevealLabelsProvider>
      </KitLabelsProvider>
    </I18nProvider>
  </StrictMode>,
);
