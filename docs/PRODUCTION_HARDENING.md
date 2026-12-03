# Production hardening increment 01

This branch is isolated from main to preserve the mid-viva prototype. Do not merge or deploy until verified.

## Implemented on the branch
- Request deadlines with cancellation for JSON requests, audio upload/download and optional genre waiting; no automatic retries for writes.
- Music DSP moved to a dedicated module worker; original exported analysis functions retained. Browser decoding and resampling remain on the main thread. A browser without Worker support uses the original synchronous DSP.
- Real session restoration screen, retry and sign-out paths, reduced-motion support and cancellation of bootstrap requests. No fake percentages or artificial delay.
- MongoDB connection selection deadline and reconnect handling; malformed and oversized input receive specific HTTP errors, and unexpected server errors no longer log full error objects.
- Deadline regression tests included in existing CI.

## Remaining verification
CI and a production build must pass. Browser testing, accessibility checks, profiling, authentication/API integration, real audio classification accuracy and database behavior have not yet been verified for this branch. The genre timeout bounds the waiting UI, but the existing classifier may continue running; fully cancellable model inference needs a separate worker lifecycle. Browser DSP estimates remain experimental. No changes to production data or live deployment.

## Remaining scope
Full product design system, persistent player, collaboration workspace/rights features where approved, deeper security audit, responsive and cross-browser QA, measured performance and real artist evaluation remain outstanding. Do not claim production readiness.
