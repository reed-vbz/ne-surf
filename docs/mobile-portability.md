# Building Nor’easter for web and mobile

The web app ships today. Keep one set of forecasts, place IDs, screens and interactions that a future iOS app can reuse. The first mobile target can run this interface in a WebView. No native project, signing credentials or plugin dependency is needed for web development.

## When adding a feature

| Need | Where it belongs | Example |
| --- | --- | --- |
| Weather, surf or snow math | Functions that take data and time as inputs | [Forecast inputs](../lib/forecastInputs.ts), [weather grids](../lib/weatherGrid.ts), [surf scoring](../lib/quality), [snow](../lib/snow.ts) |
| Screen or control | Shared React components that support touch, pointer, keyboard and reduced motion | [Sheet motion](../components/ui/sheetMotion.ts), [control styles](../app/controls.css) |
| Device storage, location, sharing, account requests or buoy data | The [platform contract](../lib/platform/contracts.ts) and [binding](../lib/platform/index.ts) | [Map](../app/MapExperience.tsx), [favorites](../lib/stars.ts) |
| Ski tracking and private draft recovery | [Ski device binding](../lib/platform/ski.ts) loaded only with the log | [Session rules](../lib/crew/skiSession.ts), [recorder UI](../components/features/mountain-activity/useRecorder.ts) |
| Data downloads | Existing forecast and radar clients, with timestamps, timeouts and freshness checks | [Cache](../lib/cache.ts), [forecast loading](../lib/useForecastData.ts) |
| Public app links | Shared, allowlisted paths and query fields | [Forecast destinations](../lib/forecastLink.ts) |
| Web installation and web updates | Web shell only | [Install state](../components/app/installState.ts), [app shell](../components/app/AppShell.tsx) |
| Private credentials, upstream aggregation or persistence | Server routes and workers | [Account route](../app/api/account/route.ts), [Crew route](../app/api/crew/[operation]/route.ts), [buoy route](../app/api/buoys/route.ts) |

Keep device-specific code small. Add one method to the contract when there is a real use for it. Use plain return types that represent cancellation, denied access or unavailable hardware when relevant. Keep interactions usable when a capability is absent. For future haptics, trigger feedback only after a successful selection or a panel settling into a new position. A cancelled press or a scroll should stay silent.

Keep guest favorites and unit choices on the device under the existing keys. Members sync through their private account, with revisions protecting concurrent changes. Keep passwords, session tokens, profile data and invite codes out of preferences, public links and logs. Explicitly copying the original link in the install wizard is a separate user action. New links should preserve the location ID, selected time and relevant view across opening, sharing and returning.

Open signup creates a private account. Share only the bare `/crew/profile` URL. A new app host should honor the same account and enrollment guards and never put credentials, keys or GPS tracks in a deep link. Keep the draft key in memory. Scope local drafts by enrollment and clear a submitted draft only after a server receipt.

The web recorder pauses when the page goes into the background. For screen-off capture, use a watch or native recorder and import GPX. A future packaged client needs an OS location service and durable device storage behind the ski binding. Test locked-screen gaps, permission changes and resumption on hardware before promising background continuity.

## Before merging

- Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`. The existing CI lint step checks the [boundaries](../eslint.config.mjs). Add tests for new capabilities in [platform.test.ts](../lib/__tests__/platform.test.ts).
- Check the affected path on desktop and a touch viewport. Exercise both installed and browser launch when changing the shell. Check keyboard focus, gesture cancellation, safe areas, unavailable storage and offline or failed requests.
- Keep the same place, units and hour across the feed, map, Storm Mode and reports. Validate that a guest and a signed-in user never share local account data. Test with isolated fixtures.
- Keep build tools and pinned framework packages on compatible patches. Review lockfile changes and run `npm audit` on clean installs. Recheck map workers, gesture timing, webcams and 3D rendering when upgrading the renderer.

Against a local preview, run `node scripts/check-platform.mjs http://127.0.0.1:3000` in Chrome. Use the preview’s actual port. Append `iphone` for touch in Playwright WebKit. Set `CHROME_PATH` or `WEBKIT_PATH` if the browser executable is outside its default location. These checks use a fresh browser context, fixture accounts and simulated location. They never require a live invitation. [Model isolation tests](../lib/__tests__/modelIsolation.test.ts) also check indirect imports by running the forecast engine without React, device services or the network client.

## When the native project starts

1. Add a separate mobile build entry and bind the platform once at build time. Web and Home Screen launches both remain web hosts. A URL parameter or user agent must never switch the host. The packaged host skips web install prompts, the service worker, web build reload polling and the iPhone Home Screen height workaround.
2. Bundle local UI assets and workers for the device. Keep dynamic account, buoy and version routes hosted. The entire Next.js project cannot be exported as static assets as-is. Verify public data hosts, fonts, map tiles, deep links and camera embedding from the packaged origin. See [Next.js static export limits](https://nextjs.org/docs/app/guides/static-exports) and [Capacitor project requirements](https://capacitorjs.com/docs/getting-started).
3. Design and review the native account transport before connecting real accounts. Preserve same-origin checks and HttpOnly cookies for the web. Do not loosen origin validation to accept a WebView. Use secure OS storage for any native credentials. Test sign-in, expiration, sign-out, competing edits and recovery.
4. Have members sign in to restore their saved locations. A new app cannot assume access to browser storage. Offer explicit transfer for device-only guest favorites if needed. Hydrate an in-memory snapshot before the first render if preferences are asynchronous.
5. Map public HTTPS links to the same destination parser. Check cold start, resume, cancellation, denied permissions and loss of signal on a physical iPhone. Verify safe areas, keyboard, low memory, WebGL recovery, background playback and power use. Browser tests cannot establish these device results.
