// app/api/workouts/sessions/[id]/route.ts
// GET: one session with its samples (for the history detail graph)
import { NextRequest, NextResponse } from 'next/server';
import { getMemberSession } from '@/app/utils/memberAuth';
import { prisma } from '@/prisma';

type Ctx = { params: Promise<{ id: string }> | { id: string } }; // works on Next 14 and 15

export async function GET(request: NextRequest, ctx: Ctx) {
  try {
    const user = await getMemberSession(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const { id } = await ctx.params;

    const session = await prisma.heartRateSession.findUnique({
      where: { id },
      include: { samples: { orderBy: { ts: 'asc' } } },
    });

    if (!session || session.memberId !== user.id) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    return NextResponse.json(session);
  } catch (error) {
    console.error('Get heart-rate session error:', error);
    return NextResponse.json({ error: 'Failed to load session' }, { status: 500 });
  }
}