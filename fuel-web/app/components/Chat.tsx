// app/components/ChatwootWidget.tsx
"use client";
import Script from "next/script";

declare global {
  interface Window {
    chatwootSDK?: {
      run: (config: { websiteToken: string; baseUrl: string }) => void;
    };
  }
}

export default function ChatwootWidget() {
  return (
    <Script
      id="chatwoot-sdk"
      strategy="afterInteractive"
      src="http://localhost:3000/packs/js/sdk.js"
      onLoad={() => {
        window.chatwootSDK?.run({
          websiteToken: "CpSVbi4naU4zh8xfeGzcyEfN",
          baseUrl: "http://localhost:3000",
        });
      }}
    />
  );
}