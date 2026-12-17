# Firebase Web Push Notification Setup Guide

A step-by-step guide for configuring frontend push notifications, service workers, Cloudflare Tunnel routing/caching, and Firebase Cloud Messaging (FCM).

---

## 1. Code Changes Required

### Frontend (`index.html`)

Replace all placeholder values in `firebaseConfig` and `VAPID_KEY` with your real Firebase project credentials. Always trim `VAPID_KEY` and pass the registered Service Worker to `getToken()`.

```javascript
const firebaseConfig = {
  apiKey: "YOUR_FIREBASE_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
  measurementId: "YOUR_MEASUREMENT_ID"
};

// Public key from Firebase Console -> Project Settings -> Cloud Messaging -> Web Push certificates
const VAPID_KEY = "YOUR_WEB_PUSH_PUBLIC_KEY";

const swReg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
const token = await getToken(messaging, {
  vapidKey: VAPID_KEY.trim(),
  serviceWorkerRegistration: swReg
});
```

### Service Worker (`firebase-messaging-sw.js`)

Use the exact same `firebaseConfig` as `index.html`. Do not reference page-level variables like `vapidKey` inside the service worker scope. Persist incoming background notifications to IndexedDB and handle `notificationclick`.

```javascript
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "YOUR_FIREBASE_API_KEY",
  authDomain: "YOUR_PROJECT.firebaseapp.com",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT.firebasestorage.app",
  messagingSenderId: "YOUR_SENDER_ID",
  appId: "YOUR_APP_ID",
  measurementId: "YOUR_MEASUREMENT_ID"
});

const messaging = firebase.messaging();
```

### Backend API (`notif-api`)

- Set `FIREBASE_SERVICE_ACCOUNT_JSON` with the Firebase Admin Service Account JSON for the same `projectId`.
- Validate `POST /notifications/broadcast` payloads (`tokens`, `title`, `body`) and ensure tokens do not contain accidental newlines or spaces.

---

## 2. Cloudflare Tunnel

1. Open your tunnel (**Networks → Tunnels → [your tunnel] → Public hostnames**)
   - Route the frontend domain (e.g., `notify.tvone.ao`) to the `nginx` container on the shared Docker network (`obs-net`).
   - `grafana.tvone.ao` → `http://nginx:80`
   - `loki.tvone.ao` → `http://nginx:80`
   - `zipkin.tvone.ao` → `http://nginx:80`
   - `notify.tvone.ao` → `http://nginx:80`
   - `api.tvone.ao` → `http://nginx:80`

---

## 3. Firebase Push Notification Setup

1. **Generate Web Push Key Pair (**`VAPID_KEY`**)**
   - Go to **Firebase Console -> Project Settings -> Cloud Messaging**.
   - Under **Web configuration -> Web Push certificates**, click **Generate key pair** (if none exists) and copy the **Key pair** public key into `VAPID_KEY`.
2. **Generate Service Account Credentials**
   - Go to **Firebase Console -> Project Settings -> Service accounts**.
   - Click **Generate new private key** and provide the JSON via `FIREBASE_SERVICE_ACCOUNT_JSON` to `notif-api`.
3. **Test Sending a Notification (**`curl`**)**
   - Paste a single-line FCM token (no line breaks inside the string):

```bash
curl https://api.tvone.ao/notifications/broadcast \
  -H "Content-Type: application/json" \
  -d '{
    "tokens": ["PASTE_SINGLE_LINE_FCM_TOKEN"],
    "title": "Test Alert",
    "body": "Hello from curl"
  }'
```

---
