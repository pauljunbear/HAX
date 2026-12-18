import { NextResponse } from 'next/server';

export function GET() {
  return NextResponse.json({
    message: 'API is working',
    timestamp: new Date().toISOString(),
    status: 'ok',
  });
}

export async function POST(request) {
  try {
    const body = await request.json();
    if (body?.action === 'health') return NextResponse.json({ status: 'healthy' });
    return NextResponse.json(
      { error: 'Only health checks are supported. Edit images locally in Studio.' },
      { status: 400 }
    );
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
}
