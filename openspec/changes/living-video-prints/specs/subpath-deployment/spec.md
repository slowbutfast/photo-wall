## MODIFIED Requirements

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
