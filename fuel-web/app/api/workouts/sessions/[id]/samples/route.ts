// app/api/workouts/sessions/[id]/samples/route.ts
// POST: upload a batch of { ts, bpm } samples. Safe to retry (duplicates are skipped).
import { NextRequest, NextResponse } from 'next/server';
import { getMemberSession } from '@/app/utils/memberAuth';
import { prisma } from '@/prisma';

type Ctx = { params: Promise<{ id: string }> | { id: string } };

export async function POST(request: NextRequest, ctx: Ctx) {
  try {
    const user = await getMemberSession(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const { id } = await ctx.params;

    const session = await prisma.heartRateSession.findUnique({ where: { id }, select: { memberId: true } });
    if (!session || session.memberId !== user.id) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const body = await request.json();
    const raw: { ts: number; bpm: number }[] = Array.isArray(body.samples) ? body.samples.slice(0, 1000) : [];

    const data = raw
      .filter((s) => Number.isFinite(s.ts) && Number.isFinite(s.bpm) && s.bpm > 20 && s.bpm < 250)
      .map((s) => ({ sessionId: id, ts: new Date(s.ts), bpm: Math.round(s.bpm) }));

    const [result] = await prisma.$transaction([
      prisma.heartRateSample.createMany({ data, skipDuplicates: true }),
      prisma.heartRateSession.update({ where: { id }, data: { lastActivityAt: new Date() } }),
    ]);

    return NextResponse.json({ saved: result.count });
  } catch (error) {
    console.error('Upload heart-rate samples error:', error);
    return NextResponse.json({ error: 'Failed to save samples' }, { status: 500 });
  }
}