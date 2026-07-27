# Control a dedicated external Chrome profile

Embedding Chromium would increase application size and couple the UI to browser internals, while controlling the user's everyday profile risks cookies and unrelated data. We choose a separately opened Chrome window with an app-dedicated persistent profile, Playwright control, and explicit human takeover for login or verification.
