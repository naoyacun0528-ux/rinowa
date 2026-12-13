import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { browserExecutable } from "./browser.mjs";

const browser = await chromium.launch({
  executablePath: browserExecutable(),
  headless: true,
});
try {
  const page = await browser.newPage();
  await page.route("**/src/main.tsx", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.goto("http://127.0.0.1:5173/rinowa/app/");
  const actual = await page.evaluate(async () => {
    const { callIceConfiguration, relayOnlyCalls } =
      await import("/rinowa/app/src/callPrivacy.tsx");
    const stun = [{ urls: "stun:example.invalid:3478" }];
    const turn = [
      {
        urls: ["turn:example.invalid:3478"],
        username: "synthetic",
        credential: "synthetic",
      },
    ];
    const direct = new RTCPeerConnection(callIceConfiguration(stun));
    const defaultPolicy = direct.getConfiguration().iceTransportPolicy;
    direct.close();
    localStorage.setItem("rinowa-calls-relay-only", "1");
    let rejected = false;
    try {
      callIceConfiguration(stun);
    } catch {
      rejected = true;
    }
    const relay = new RTCPeerConnection(callIceConfiguration(turn));
    const selected = relay.getConfiguration().iceTransportPolicy;
    relay.setConfiguration({ ...relay.getConfiguration(), iceServers: turn });
    const renewed = relay.getConfiguration().iceTransportPolicy;
    relay.close();
    const saved = relayOnlyCalls();
    localStorage.removeItem("rinowa-calls-relay-only");
    return { defaultPolicy, rejected, selected, renewed, saved };
  });
  assert.deepEqual(actual, {
    defaultPolicy: "all",
    rejected: true,
    selected: "relay",
    renewed: "relay",
    saved: true,
  });
  console.log(
    "PASS call privacy: STUN-only refusal, persisted opt-in, native RTC relay policy and renewal.",
  );
} finally {
  await browser.close();
}
