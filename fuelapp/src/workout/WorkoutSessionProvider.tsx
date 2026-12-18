import { createContext, useContext, useEffect, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useWorkoutSession } from './useWorkoutSession';
import type { Profile } from './zones';

const USE_MOCK = process.env.EXPO_PUBLIC_MOCK_BAND === '1';
const Ctx = createContext<ReturnType<typeof useWorkoutSession> | null>(null);

export function WorkoutSessionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const member: any = user;

  const profile = useMemo<Profile>(
    () => ({
      age: Number(member?.age) > 0 ? Number(member.age) : 30,
      weightKg: Number(member?.weight) > 0 ? Number(member.weight) : 70,
      sex: String(member?.gender ?? '').toLowerCase().startsWith('f') ? 'female' : 'male',
    }),
    [member?.age, member?.weight, member?.gender]
  );

  const session = useWorkoutSession(profile, USE_MOCK);

  // release the band only when the member logs out
  useEffect(() => {
    if (!user && session.status !== 'idle') {
      session.disconnect();
    }
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  return <Ctx.Provider value={session}>{children}</Ctx.Provider>;
}

export const useWorkout = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWorkout must be used inside WorkoutSessionProvider');
  return v;
};