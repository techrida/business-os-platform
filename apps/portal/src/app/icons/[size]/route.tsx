import { ImageResponse } from 'next/og';

import { PWA_ICON_SIZES, PWA_THEME_COLOR, type PwaIconSize } from '@/lib/pwa';

export const runtime = 'nodejs';

/** The app icon: a white rounded square on cobalt, inside the safe zone of a maskable icon. No text, so no font. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ size: string }> },
): Promise<Response> {
  const { size } = await params;
  const px = Number(size);
  if (!(PWA_ICON_SIZES as readonly number[]).includes(px)) {
    return new Response('Not found', { status: 404 });
  }
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: PWA_THEME_COLOR,
      }}
    >
      <div style={{ width: '46%', height: '46%', borderRadius: '22%', background: '#ffffff' }} />
    </div>,
    { width: px as PwaIconSize, height: px, headers: { 'cache-control': 'public, max-age=86400' } },
  );
}
