# Final prototype deployment

This repository imports MusicLink source commit `2e8d1c5fa785d56c8c927e4191385e3cc72d0e80`. The Vercel frontend uses root `client`, Vite, and `VITE_API_URL=/api`. Its same-origin `/api` rewrite forwards to the existing MusicLink API. Accounts and records are shared with the existing prototype; the new site is not an isolated database environment. Server and Python source are included for academic review but a new backend requires separate secure configuration. No secrets are committed. The original MusicLink deployment remains unchanged.
