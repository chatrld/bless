/* sw.js — 알림만 받는 서비스 워커 (화면 파일을 저장해 두지 않음: 항상 최신 화면을 씀)
   GitHub Actions(ai.py notify)가 보낸 알림을 띄우고, 누르면 앱을 연다. */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
    var d = {};
    try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
    e.waitUntil((async function () {
        try { if (self.navigator && self.navigator.setAppBadge) await self.navigator.setAppBadge(); } catch (x) {}
        await self.registration.showNotification(d.title || '톡', {
            body: d.body || '새 메시지가 왔어요',
            icon: 'icons/icon-192.png',
            badge: 'icons/icon-192.png',
            tag: d.tag || 'chat',
            renotify: true,
            data: { tab: d.tab || 'chat' }
        });
    })());
});

self.addEventListener('notificationclick', function (e) {
    e.notification.close();
    var tab = (e.notification.data && e.notification.data.tab) || 'chat';
    e.waitUntil((async function () {
        var all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (var i = 0; i < all.length; i++) {
            if ('focus' in all[i]) { all[i].postMessage({ tab: tab }); return all[i].focus(); }
        }
        return self.clients.openWindow(new URL('./#' + tab, self.registration.scope).href);
    })());
});
