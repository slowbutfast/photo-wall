# subpath-deployment Specification

## Purpose
TBD - created by archiving change portfolio-subpath-deploy. Update Purpose after archive.
## Requirements
### Requirement: Single build-time base path
The app SHALL be served under the base path `/photos`. The value SHALL be defined exactly once, as the exported constant `BASE_PATH` in `src/lib/basePath.ts`, and `next.config.ts` SHALL set `basePath` by importing that constant. No other module SHALL hard-code the string `/photos`.

#### Scenario: Pages and route handlers resolve under the base path
- **WHEN** a production build is served and a client requests `/photos`, `/photos/api/wall` and `/photos/textures/wall/wall_albedo.webp`
- **THEN** each SHALL return `200`, and the same paths without the `/photos` prefix SHALL return `404`

#### Scenario: Base path has one source of truth
- **WHEN** the repository is searched for the literal `'/photos'` or `"/photos"` outside `src/lib/basePath.ts`, tests and OpenSpec artifacts
- **THEN** there SHALL be no matches

### Requirement: Root-relative client URLs carry the base path
Every root-relative URL the browser requests from photo-wall SHALL pass through the pure helper `withBase(path)`. This covers `fetch` and `XMLHttpRequest` targets, `<img>`/`<iframe>`/`new Image()` sources and manifest endpoint defaults. `withBase` SHALL prefix paths beginning with a single `/` with `BASE_PATH`. It SHALL return absolute URLs (`http:`, `https:`, `data:`, `blob:`, protocol-relative `//`) unchanged, and it SHALL NOT double-prefix a path that already starts with `BASE_PATH/` or equals `BASE_PATH`.

#### Scenario: API fetch is prefixed
- **WHEN** `withBase('/api/wall')` is called
- **THEN** it SHALL return `/photos/api/wall`

#### Scenario: Absolute and already-prefixed URLs pass through
- **WHEN** `withBase` receives `https://cdn.example.com/a.jpg`, `//cdn.example.com/a.jpg`, `data:image/png;base64,AA`, `/photos/api/wall` or `/photos`
- **THEN** it SHALL return each input unchanged

#### Scenario: No raw root-relative client URLs remain
- **WHEN** modules under `src/app`, `src/components`, `src/store` and `src/lib/dev` (excluding `__tests__` and `src/app/api/**` route handlers) are searched, after stripping comments, for single-quoted, double-quoted or template literals beginning with `/api/`, `/textures/`, `/demo` or `/fonts/` that are not the argument of `withBase(`
- **THEN** there SHALL be no matches

#### Scenario: Wall loads end-to-end under the base path
- **WHEN** `http://localhost:<port>/photos?demo=4` is opened in a browser
- **THEN** the manifest, the four wall textures, the demo photos and the YouTube thumbnails SHALL all load with `200`, and no request SHALL target a path outside `/photos/` on the app origin

### Requirement: Base-path-safe webfonts
TeX Gyre Heros `@font-face` sources SHALL be referenced with bundler-relative `url()` paths, so the emitted font URLs live under `/photos/_next/static/`. No `@font-face` `src` SHALL use an absolute `/fonts/` path.

#### Scenario: Fonts load under the base path
- **WHEN** the production build is served under `/photos` and the wall page renders
- **THEN** every `.woff2` request SHALL resolve under `/photos/_next/static/` with `200`, and the computed font of the placard title SHALL resolve to TeX Gyre Heros where Helvetica Neue and Helvetica are unavailable

### Requirement: photo-wall emits its own Content-Security-Policy
Every photo-wall response SHALL carry a static `Content-Security-Policy` header and `X-Frame-Options: DENY`, set in `next.config.ts` `headers()` and built by `buildContentSecurityPolicy({ cdnOrigin, videoCdnOrigin, isDev, allowYoutubeApi, allowBunnyStreamUpload })`. Public routes (`/photos` and all non-admin paths) SHALL use `allowYoutubeApi: false` and `allowBunnyStreamUpload: false`:
- `default-src 'self'`
- `script-src 'self' 'unsafe-inline'` (plus `'unsafe-eval'` only when `isDev`)
- `style-src 'self' 'unsafe-inline'`
- `img-src 'self' data: blob:` plus `cdnOrigin` when configured
- `media-src 'self' blob:` plus `cdnOrigin` (when configured) and `videoCdnOrigin` (when configured and distinct from `cdnOrigin`)
- `font-src 'self'`
- `connect-src 'self'` (plus `ws:` only when `isDev`)
- `frame-src https://www.youtube-nocookie.com`
- `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`

Studio routes (`/photos/admin` and `/photos/admin/:path*`) SHALL use `allowYoutubeApi: true` and `allowBunnyStreamUpload: true`, adding `https://www.youtube.com` to `script-src` and `frame-src` (for soundtrack duration probing) and `https://video.bunnycdn.com` to `connect-src` (for direct browser TUS video uploads to Bunny Stream) without loosening the public gallery CSP.

#### Scenario: Public routes allow video CDN in media-src while keeping connect-src strict
- **WHEN** `buildContentSecurityPolicy({ cdnOrigin: 'https://cdn.gregory-lazatin.com', videoCdnOrigin: 'https://vz-12345.b-cdn.net', isDev: false, allowYoutubeApi: false, allowBunnyStreamUpload: false })` is called
- **THEN** `media-src` SHALL be `'self' blob: https://cdn.gregory-lazatin.com https://vz-12345.b-cdn.net`, `connect-src` SHALL be `'self'`, and `https://video.bunnycdn.com` SHALL NOT appear anywhere in the public policy

#### Scenario: Studio routes allow Bunny Stream TUS endpoint in connect-src alongside YouTube IFrame API
- **WHEN** `buildContentSecurityPolicy({ cdnOrigin: 'https://cdn.gregory-lazatin.com', videoCdnOrigin: 'https://vz-12345.b-cdn.net', isDev: false, allowYoutubeApi: true, allowBunnyStreamUpload: true })` is called
- **THEN** `connect-src` SHALL be `'self' https://video.bunnycdn.com`, `media-src` SHALL allow both CDN origins and `blob:`, `script-src` and `frame-src` SHALL allow `https://www.youtube.com`, and `frame-ancestors` SHALL remain `'none'`
