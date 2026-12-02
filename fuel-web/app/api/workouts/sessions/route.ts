// app/api/workouts/sessions/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getMemberSession } from '@/app/utils/memberAuth';
import { prisma } from '@/prisma';

// "YYYY-MM-DD" in Asia/Kolkata (same convention as MemberAttendance.dateKey).
// If you already have a shared dateKey helper, use that instead.
const dateKeyIST = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);

// POST: start a session
export async function POST(request: NextRequest) {
  try {
    const user = await getMemberSession(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    const memberId: string = user.id;

    const body = await request.json();
    const sessionId = String(body.sessionId ?? '');
    const bandCode = String(body.bandCode ?? '').trim().toUpperCase();
    const startedAtMs = Number(body.startedAt);
    const maxHrUsed = Number.isFinite(Number(body.maxHrUsed)) ? Math.round(Number(body.maxHrUsed)) : null;

    if (!sessionId || !bandCode || !Number.isFinite(startedAtMs)) {
      return NextResponse.json({ error: 'sessionId, bandCode and startedAt are required' }, { status: 400 });
    }

    // Idempotent: the app may retry the same start request.
    const existing = await prisma.heartRateSession.findUnique({ where: { id: sessionId } });
    if (existing) {
      if (existing.memberId !== memberId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      return NextResponse.json({ id: existing.id });
    }

    // One member per band at a time. Ignore sessions idle for 15+ minutes (crashed apps).
    const inUse = await prisma.heartRateSession.findFirst({
      where: {
        bandCode,
        endedAt: null,
        memberId: { not: memberId },
        lastActivityAt: { gt: new Date(Date.now() - 15 * 60 * 1000) },
      },
      select: { id: true },
    });
    if (inUse) return NextResponse.json({ error: 'Band is in use' }, { status: 409 });

    const member = await prisma.member.findUnique({ where: { id: memberId }, select: { branchId: true } });
    const startedAt = new Date(startedAtMs);

    const session = await prisma.heartRateSession.create({
      data: {
        id: sessionId,
        memberId,
        branchId: member?.branchId ?? null,
        bandCode,
        dateKey: dateKeyIST(startedAt),
        startedAt,
        maxHrUsed,
      },
    });

    return NextResponse.json({ id: session.id });
  } catch (error) {
    console.error('Start heart-rate session error:', error);
    return NextResponse.json({ error: 'Failed to start session' }, { status: 500 });
  }
}

// GET: history list (summaries only, newest first)
export async function GET(request: NextRequest) {
  try {
    const user = await getMemberSession(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const sessions = await prisma.heartRateSession.findMany({
      where: { memberId: user.id, endedAt: { not: null } },
      orderBy: { startedAt: 'desc' },
      take: 50,
    });

    return NextResponse.json(sessions);
  } catch (error) {
    console.error('List heart-rate sessions error:', error);
    return NextResponse.json({ error: 'Failed to load sessions' }, { status: 500 });
  }
}