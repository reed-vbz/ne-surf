// The Install button's browser rules (lib/install.ts): which way each browser adds Nor’easter to a home screen.
import { describe, expect, it } from "vitest";
import { installedPhoneHeight, phoneInstall, forecastDestination, installWay, isForecastLink, welcomeWay } from "../install";

const UA = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
  ipadDesktop: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  chromeIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.7390.96 Mobile/15E148 Safari/604.1",
  firefoxIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Mobile/15E148 Safari/605.1.15",
  instagramIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 385.0.0.37.111 (iPhone15,3; iOS 18_6; en_US; en; scale=3.00; 1290x2796; 735419586)",
  facebookIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/500.0.0.0;FBBV/1;FBDV/iPhone15,3;FBMD/iPhone;FBSN/iOS;FBSV/18.6;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]",
  googleAppIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/385.0.795445823 Mobile/15E148 Safari/604.1",
  androidChrome: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
  samsung: "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36",
  firefoxAndroid: "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0",
  instagramAndroid: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36 Instagram 385.0.0.47.74 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; en_US; 735419586)",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  winEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:143.0) Gecko/20100101 Firefox/143.0",
};
const way = (ua: string, touchPoints = 0, prompt = false) => installWay({ ua, touchPoints, prompt });

describe("installWay", () => {
  it("uses Chromium's own dialog whenever it is waiting, on any device", () => {
    expect(way(UA.androidChrome, 5, true)).toBe("prompt");
    expect(way(UA.macChrome, 0, true)).toBe("prompt");
    expect(way(UA.winEdge, 0, true)).toBe("prompt");
  });
  it("tells iPhones and iPads the Share steps, in Safari or another browser", () => {
    expect(way(UA.iphoneSafari, 5)).toBe("ios-safari");
    expect(way(UA.ipadDesktop, 5)).toBe("ios-safari");   // iPadOS calls itself a Mac; the touch screen gives it away
    expect(way(UA.chromeIos, 5)).toBe("ios-browser");
    expect(way(UA.firefoxIos, 5)).toBe("ios-browser");
  });
  it("sends a link opened inside another app's browser to Safari or Chrome first", () => {
    expect(way(UA.instagramIos, 5)).toBe("ios-inapp");
    expect(way(UA.facebookIos, 5)).toBe("ios-inapp");
    expect(way(UA.googleAppIos, 5)).toBe("ios-inapp");   // the Google app says "Safari" too
    expect(way(UA.instagramAndroid, 5)).toBe("android-inapp");
  });
  it("points Android browsers without a dialog (yet) at their menu", () => {
    expect(way(UA.androidChrome, 5)).toBe("android");
    expect(way(UA.samsung, 5)).toBe("android");
    expect(way(UA.firefoxAndroid, 5)).toBe("android");
  });
  it("offers Safari on a Mac its Add to Dock, and nothing where there is no way in", () => {
    expect(way(UA.macSafari)).toBe("mac-safari");
    expect(way(UA.macChrome)).toBeNull();   // not offered yet: the button comes with Chrome's dialog
    expect(way(UA.winEdge)).toBeNull();
    expect(way(UA.macFirefox)).toBeNull();
  });
});

describe("first visit from a shared forecast", () => {
  it("includes the feed, map and full reports while leaving utility pages alone", () => {
    for (const path of ["/", "/spots/wells-me", "/mountains/cannon-mountain-nh/"]) {
      expect(isForecastLink(path)).toBe(true);
    }
    for (const path of ["/about", "/sandbox/nh", "/verify-spots", "/spots/", "/api/version"]) {
      expect(isForecastLink(path)).toBe(false);
    }
  });
  it("shows desktop instructions until the native installer is available", () => {
    const browser = { ua: UA.macChrome, touchPoints: 0, prompt: false };
    expect(welcomeWay(browser)).toBe("desktop-chrome");
    expect(welcomeWay({ ...browser, ua: UA.winEdge })).toBe("desktop-edge");
    expect(welcomeWay({ ...browser, prompt: true })).toBe("prompt");
    expect(welcomeWay({ ...browser, ua: UA.macFirefox })).toBeNull();
    expect(welcomeWay({ ...browser, ua: UA.instagramAndroid })).toBe("android-inapp");
  });
});

describe("phone install gate", () => {
  it("requires an app window on phones even when a system prompt is absent", () => {
    expect(phoneInstall(UA.iphoneSafari, 5)).toBe(true);
    expect(phoneInstall(UA.instagramIos, 5)).toBe(true);
    expect(phoneInstall(UA.androidChrome, 5)).toBe(true);
    expect(phoneInstall(UA.winEdge, 0)).toBe(false);
  });
  it("hands off only public forecast parameters", () => {
    expect(forecastDestination(new URL("https://example.org/?place=wells-me&mode=surf&token=private"))).toBe("/?place=wells-me&mode=surf");
    expect(forecastDestination(new URL("https://example.org/mountains/cannon-mountain-nh"))).toBe("/mountains/cannon-mountain-nh");
    expect(forecastDestination(new URL("https://example.org//other.com"))).toBeNull();
  });
});

describe("installed phone frame", () => {
  const screen = { width: 393, height: 852 };
  it("keeps the feed height when WebKit takes the status bar off the map viewport", () => {
    for (const height of [852, 797, 793, 852]) {
      expect(installedPhoneHeight(true, screen, 393, height, 59)).toBe(852);
    }
  });
  it("respects browser windows, keyboard resizes, rotation and split views", () => {
    expect(installedPhoneHeight(false, screen, 393, 797, 59)).toBeNull();
    expect(installedPhoneHeight(true, screen, 393, 510, 59)).toBeNull();
    expect(installedPhoneHeight(true, screen, 852, 393, 0)).toBeNull();
    expect(installedPhoneHeight(true, screen, 360, 797, 59)).toBeNull();
    expect(installedPhoneHeight(true, screen, 393, 797, 0)).toBeNull();
  });
});
