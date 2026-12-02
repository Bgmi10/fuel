// app/api/workouts/sessions/[id]/finish/route.ts
// POST: close the session and store the final summary.
import { NextRequest, NextResponse } from 'next/server';
import { getMemberSession } from '@/app/utils/memberAuth';
import { prisma } from '@/prisma';

type Ctx = { params: Promise<{ id: string }> | { id: string } };

const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);

export async function POST(request: NextRequest, ctx: Ctx) {
  try {
    const user = await getMemberSession(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const { id } = await ctx.params;

    const session = await prisma.heartRateSession.findUnique({ where: { id }, select: { memberId: true } });
    if (!session || session.memberId !== user.id) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const b = await request.json();
    const z: unknown[] = Array.isArray(b.zoneSeconds) ? b.zoneSeconds : [];

    await prisma.heartRateSession.update({
      where: { id },
      data: {
        endedAt: new Date(Number.isFinite(Number(b.endedAt)) ? Number(b.endedAt) : Date.now()),
        lastActivityAt: new Date(),
        activeSeconds: int(b.activeSeconds),
        avgHr: int(b.avgHr),
        maxHr: int(b.maxHr),
        calories: int(b.calories),
        z1Sec: int(z[0]),
        z2Sec: int(z[1]),
        z3Sec: int(z[2]),
        z4Sec: int(z[3]),
        z5Sec: int(z[4]),
      },
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Finish heart-rate session error:', error);
    return NextResponse.json({ error: 'Failed to finish session' }, { status: 500 });
  }
}