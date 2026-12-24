import "@douyinfe/semi-ui-19/dist/css/semi.min.css";
import "./review-admin/douyin-creator-theme.css";
import { LocaleProvider } from "@douyinfe/semi-ui-19";
import zh_CN from "@douyinfe/semi-ui-19/lib/es/locale/source/zh_CN";
import type { Messages } from "@lingui/core";
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { messages } from "@rakazo/i18n/locales/zh-CN/messages.po";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ReviewAdmin } from "./ReviewAdmin";

const i18n = setupI18n({ locale: "zh-CN", messages: { "zh-CN": messages as Messages } });
// Compile fallback source messages with {0}/{name} placeholders when a zh-CN entry is absent.
i18n.setMessagesCompiler((message) => {
  const tokens: Array<string | [string]> = [];
  let last = 0;
  for (const match of message.matchAll(/\{(\w+)\}/g)) {
    const start = match.index ?? 0;
    if (start > last) tokens.push(message.slice(last, start));
    tokens.push([match[1]!]);
    last = start + match[0].length;
  }
  if (last < message.length) tokens.push(message.slice(last));
  return tokens;
});

const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LocaleProvider locale={zh_CN}>
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <ReviewAdmin />
        </QueryClientProvider>
      </I18nProvider>
    </LocaleProvider>
  </StrictMode>,
);
