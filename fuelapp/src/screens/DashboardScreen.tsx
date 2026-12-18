import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import tw from "twrnc";

import {
  Apple,
  CalendarDays,
  ChevronRight,
  Clock3,
  Dumbbell,
  Flame,
  MapPin,
  Scale,
  Target,
  TrendingDown,
  TrendingUp,
  WalletCards,
} from "lucide-react-native";

import { request } from "../api/client";
import { useAuth } from "../contexts/AuthContext";

/* ------------------------------------------------------------------ */
/* CONFIG – adjust to your project                                     */
/* ------------------------------------------------------------------ */

// Path relative to the base URL your `request` client already uses.
const DASHBOARD_URL = "/member/dashboard";

// Expo Router paths
const FOOD_LOG_ROUTE = "/nutrition/food-tracker";
const WORKOUT_ROUTE = "/workout-plans";

/* ------------------------------------------------------------------ */
/* TYPES                                                               */
/* ------------------------------------------------------------------ */

type FitnessEntry = {
  id: string;
  weight: number | null;
  height: number | null;
  bmi: number | null;
  bodyFatPercentage: number | null;
  assessmentDate: string;
};

type DashboardData = {
  member: {
    id: string;
    name: string;
    profileImage: string | null;
    onBoardCompleted: boolean;
  };

  membershipSummary: {
    activeCount: number;
    nextExpiry: {
      subscriptionId: string;
      packageName: string;
      endDate: string;
      daysRemaining: number;
    } | null;
  };

  memberships: Array<{
    id: string;
    serviceName: string;
    packageName: string;
    branchName: string;
    usageType: "DURATION_BASED" | "SESSION_BASED";
    totalSessions: number | null;
    remainingSessions: number | null;
    usedSessions: number | null;
    startDate: string;
    endDate: string;
    status: "ACTIVE" | "FROZEN" | "EXPIRED" | "CANCELLED";
    daysRemaining: number;
  }>;

  paymentSummary: {
    outstandingBalance: number;
    outstandingInvoiceCount: number;
    invoices: Array<{
      id: string;
      invoiceNumber: string;
      serviceName: string;
      packageName: string;
      balanceAmount: number;
      finalAmount: number;
      paidAmount: number;
      status: string;
      createdAt: string;
    }>;
    latestPayment: {
      id: string;
      receiptNumber: string;
      amount: number;
      paymentMode: string;
      paidAt: string;
      invoice: { packageName: string; serviceName: string };
    } | null;
  };

  nextBooking: {
    id: string;
    bookingDate: string;
    resolvedBookingDay: string;
    status: string;
    slot: { id: string; name: string; startTime: string; endTime: string };
    branch: { id: string; name: string };
    package: { id: string; name: string; service: { id: string; name: string } };
  } | null;

  fitness: {
    latest: FitnessEntry | null;
    previous: FitnessEntry | null;
    weightChange: number | null;
    bodyFatChange: number | null;
  };

  nutrition: {
    plan: {
      id: string;
      title: string | null;
      targetCalories: number;
      targetProtein: number;
      targetCarbs: number;
      targetFat: number;
      macroDistributionType: "GRAMS" | "PERCENTAGE";
      targetProteinPercentage: number | null;
      targetCarbsPercentage: number | null;
      targetFatPercentage: number | null;
      startDate: string;
      endDate: string;
    } | null;
    logged: { calories: number; protein: number; carbs: number; fat: number };
    mealCount: number;
    foodItemCount: number;
  };

  todayWorkout: {
    planId: string;
    planTitle: string;
    description: string | null;
    dayId: string;
    dayNumber: number;
    dayName: string;
    exerciseCount: number;
    exercises: Array<{
      id: string;
      exerciseName: string;
      sets: number | null;
      reps: number | null;
      weight: number | null;
      restSeconds: number | null;
      notes: string | null;
      sortOrder: number;
    }>;
  } | null;
};

/* ------------------------------------------------------------------ */
/* HELPERS                                                             */
/* ------------------------------------------------------------------ */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n: number) => `${n}`.padStart(2, "0");

const formatMoney = (value: number) =>
  `₹${Math.round(value / 100).toLocaleString("en-IN")}`;

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

const formatBookingDate = (dateKey: string) => {
  const d = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "—";
  return `${WEEKDAYS[d.getDay()]}, ${pad(d.getDate())} ${MONTHS[d.getMonth()]}`;
};

const percentage = (current: number, target: number) => {
  if (target <= 0 || current <= 0) return 0;
  return Math.min(100, Math.round((current / target) * 100));
};

const metricValue = (value: number | null | undefined, suffix: string) =>
  value === null || value === undefined ? "—" : `${value} ${suffix}`;

// Hour in IST regardless of device timezone
const getGreeting = () => {
  const hour = new Date(Date.now() + 5.5 * 60 * 60 * 1000).getUTCHours();
  if (hour >= 5 && hour < 12) return "Good Morning";
  if (hour >= 12 && hour < 17) return "Good Afternoon";
  if (hour >= 17 && hour < 21) return "Good Evening";
  return "Good Night";
};

/* ------------------------------------------------------------------ */
/* SMALL COMPONENTS (kept outside the screen so they don't remount)    */
/* ------------------------------------------------------------------ */

const Card = ({ children }: any) => (
  <View style={tw`bg-neutral-950 border border-neutral-900 rounded-3xl p-5 mb-5`}>
    {children}
  </View>
);

const SectionTitle = ({ icon, title, subtitle, right }: any) => (
  <View style={tw`flex-row items-start justify-between`}>
    <View style={tw`flex-1 pr-3`}>
      <View style={tw`flex-row items-center`}>
        {icon}
        <Text style={tw`text-white text-xl font-bold ml-2`}>{title}</Text>
      </View>
      {!!subtitle && (
        <Text style={tw`text-neutral-500 text-sm mt-2`}>{subtitle}</Text>
      )}
    </View>
    {right}
  </View>
);

const StatCard = ({ icon, label, value, caption, valueStyle }: any) => (
  <View style={tw`w-[48%] bg-neutral-950 border border-neutral-900 rounded-2xl p-4 mb-4`}>
    <View style={tw`flex-row items-center justify-between`}>
      {icon}
      <Text style={tw`text-neutral-500 text-xs`}>{label}</Text>
    </View>

    <Text
      numberOfLines={1}
      style={[tw`text-white text-2xl font-bold mt-4`, valueStyle]}
    >
      {value}
    </Text>

    <Text style={tw`text-neutral-400 text-sm mt-1`}>{caption}</Text>
  </View>
);

const Tile = ({ label, value, valueStyle, style }: any) => (
  <View style={[tw`bg-neutral-900 rounded-xl p-3`, style]}>
    <Text style={tw`text-neutral-500 text-xs`}>{label}</Text>
    <Text style={[tw`text-white text-sm font-medium mt-2`, valueStyle]}>
      {value}
    </Text>
  </View>
);

const Empty = ({ icon, message, children }: any) => (
  <View
    style={[
      tw`mt-5 items-center rounded-2xl border border-neutral-800 py-10`,
      { borderStyle: "dashed" },
    ]}
  >
    {icon}
    <Text style={tw`text-neutral-400 text-sm ${icon ? "mt-3" : ""}`}>
      {message}
    </Text>
    {children}
  </View>
);

const ProgressRow = ({ label, current, target, unit, progress, barColor }: any) => (
  <View style={tw`mb-4`}>
    <View style={tw`flex-row items-center justify-between mb-2`}>
      <Text style={tw`text-neutral-300 text-sm`}>{label}</Text>
      <Text style={tw`text-neutral-500 text-xs`}>
        {current} / {target} {unit}
      </Text>
    </View>

    <View style={tw`h-2.5 rounded-full bg-neutral-800 overflow-hidden`}>
      <View
        style={[
          tw`h-full rounded-full`,
          { width: `${progress}%`, backgroundColor: barColor },
        ]}
      />
    </View>
  </View>
);

/* ------------------------------------------------------------------ */
/* SCREEN                                                              */
/* ------------------------------------------------------------------ */

export default function Dashboard() {
  const router = useRouter();
  const { user: member } = useAuth();

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const greeting = useMemo(getGreeting, []);

  const fetchDashboard = useCallback(async (isRefresh = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError("");

      const res = await request({
        method: "GET",
        url: DASHBOARD_URL,
      });

      if (!res.success) {
        throw new Error(res.message || "Failed to load dashboard");
      }

      setDashboard(res);
    } catch (err: any) {
      console.log(err);
      setError(err.message || "Failed to load dashboard");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (member) fetchDashboard();
    else setLoading(false);
  }, [member, fetchDashboard]);

  const nutritionProgress = useMemo(() => {
    const plan = dashboard?.nutrition.plan;
    const logged = dashboard?.nutrition.logged;
    if (!plan || !logged) return null;

    return {
      calories: percentage(logged.calories, plan.targetCalories),
      protein: percentage(logged.protein, plan.targetProtein),
      carbs: percentage(logged.carbs, plan.targetCarbs),
      fat: percentage(logged.fat, plan.targetFat),
    };
  }, [dashboard]);

  const primaryMembership = dashboard?.memberships?.[0] ?? null;
  const latestFitness = dashboard?.fitness.latest ?? null;
  const weightChange = dashboard?.fitness.weightChange ?? null;
  const bodyFatChange = dashboard?.fitness.bodyFatChange ?? null;
  const nextExpiry = dashboard?.membershipSummary.nextExpiry ?? null;
  const nextBooking = dashboard?.nextBooking ?? null;
  const nutritionPlan = dashboard?.nutrition.plan ?? null;
  const todayWorkout = dashboard?.todayWorkout ?? null;

  const outstanding = dashboard?.paymentSummary.outstandingBalance ?? 0;
  const outstandingCount = dashboard?.paymentSummary.outstandingInvoiceCount ?? 0;

  if (loading) {
    return (
      <View style={tw`flex-1 bg-black items-center justify-center`}>
        <ActivityIndicator size="large" color="#A3E635" />
      </View>
    );
  }

  if (!member) {
    return (
      <View style={tw`flex-1 bg-black p-5`}>
        <View style={tw`bg-red-900 border border-red-700 rounded-xl p-4`}>
          <Text style={tw`text-red-300`}>
            Please sign in to view your dashboard.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <ScrollView
      style={tw`flex-1 bg-black`}
      contentContainerStyle={tw`p-5 pb-10`}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => fetchDashboard(true)}
          tintColor="#A3E635"
          colors={["#A3E635"]}
          progressBackgroundColor="#171717"
        />
      }
    >
      {/* HEADER */}
      <View style={tw`mb-6`}>
        <Text style={tw`text-lime-400 text-sm font-medium`}>{greeting}</Text>

        <Text style={tw`text-white text-2xl font-bold mt-1`}>
          {dashboard?.member.name || member.name}
        </Text>

        <Text style={tw`text-neutral-400 text-sm mt-2`}>
          Here is your fitness, nutrition and workout overview for today.
        </Text>
      </View>

      {!!error && (
        <View style={tw`bg-red-900 border border-red-700 rounded-xl p-4 mb-5`}>
          <Text style={tw`text-red-300`}>{error}</Text>

          <TouchableOpacity onPress={() => fetchDashboard()} style={tw`mt-2`}>
            <Text style={tw`text-red-200 font-semibold`}>Try again</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* SUMMARY GRID */}
      <View style={tw`flex-row flex-wrap justify-between`}>
        <StatCard
          icon={<Dumbbell size={21} color="#A3E635" />}
          label="Membership"
          value={dashboard?.membershipSummary.activeCount ?? 0}
          caption="Active memberships"
        />

        <StatCard
          icon={
            <WalletCards size={21} color={outstanding > 0 ? "#F87171" : "#34D399"} />
          }
          label="Payment"
          value={formatMoney(outstanding)}
          valueStyle={outstanding > 0 ? tw`text-red-400` : undefined}
          caption={`${outstandingCount} outstanding invoice${
            outstandingCount === 1 ? "" : "s"
          }`}
        />

        <StatCard
          icon={<CalendarDays size={21} color="#A78BFA" />}
          label="Next Expiry"
          value={nextExpiry?.daysRemaining ?? "—"}
          caption={nextExpiry ? "days remaining" : "No active membership"}
        />

        <StatCard
          icon={<Clock3 size={21} color="#22D3EE" />}
          label="Next Booking"
          value={nextBooking?.slot.name || "No booking"}
          valueStyle={tw`text-lg`}
          caption={
            nextBooking
              ? formatBookingDate(nextBooking.resolvedBookingDay)
              : "Book your next session"
          }
        />
      </View>

      {/* MEMBERSHIP OVERVIEW */}
      <Card>
        <SectionTitle
          title="Membership Overview"
          subtitle="Current access and remaining validity."
          right={<Dumbbell size={22} color="#A3E635" />}
        />

        {primaryMembership ? (
          <View style={tw`mt-5`}>
            <View style={tw`bg-neutral-900 border border-neutral-800 rounded-2xl p-4`}>
              <View style={tw`flex-row flex-wrap items-center`}>
                <Text style={tw`text-white font-semibold mr-2`}>
                  {primaryMembership.packageName}
                </Text>

                <View
                  style={tw`px-2.5 py-1 rounded-full ${
                    primaryMembership.status === "ACTIVE"
                      ? "bg-lime-400"
                      : "bg-blue-900"
                  }`}
                >
                  <Text
                    style={tw`text-[11px] font-semibold ${
                      primaryMembership.status === "ACTIVE"
                        ? "text-black"
                        : "text-blue-300"
                    }`}
                  >
                    {primaryMembership.status}
                  </Text>
                </View>
              </View>

              <Text style={tw`text-neutral-400 text-sm mt-2`}>
                {primaryMembership.serviceName}
              </Text>

              <View style={tw`flex-row items-center mt-1`}>
                <MapPin size={13} color="#737373" />
                <Text style={tw`text-neutral-500 text-xs ml-1.5`}>
                  {primaryMembership.branchName}
                </Text>
              </View>

              <View style={tw`mt-4`}>
                {primaryMembership.usageType === "SESSION_BASED" ? (
                  <>
                    <Text style={tw`text-violet-300 text-2xl font-bold`}>
                      {primaryMembership.remainingSessions}
                    </Text>
                    <Text style={tw`text-neutral-500 text-xs`}>
                      of {primaryMembership.totalSessions} sessions remaining
                    </Text>
                  </>
                ) : (
                  <>
                    <Text style={tw`text-cyan-300 text-lg font-semibold`}>
                      Unlimited Access
                    </Text>
                    <Text style={tw`text-neutral-500 text-xs`}>Until expiry</Text>
                  </>
                )}
              </View>
            </View>

            <View style={tw`flex-row mt-3`}>
              <Tile
                style={tw`flex-1 mr-2`}
                label="Start Date"
                value={formatDate(primaryMembership.startDate)}
              />
              <Tile
                style={tw`flex-1 mr-2`}
                label="End Date"
                value={formatDate(primaryMembership.endDate)}
              />
              <Tile
                style={tw`flex-1`}
                label="Remaining"
                value={`${primaryMembership.daysRemaining} days`}
                valueStyle={tw`text-lime-300 font-semibold`}
              />
            </View>
          </View>
        ) : (
          <Empty message="No active membership found." />
        )}
      </Card>

      {/* UPCOMING SESSION */}
      <Card>
        <SectionTitle
          title="Upcoming Session"
          right={<Clock3 size={20} color="#22D3EE" />}
        />

        {nextBooking ? (
          <View style={tw`mt-5`}>
            <Text style={tw`text-white text-lg font-semibold`}>
              {nextBooking.slot.name}
            </Text>

            <Text style={tw`text-neutral-400 text-sm mt-2`}>
              {nextBooking.package.service.name}
            </Text>

            <View style={tw`flex-row items-center mt-5`}>
              <CalendarDays size={15} color="#737373" />
              <Text style={tw`text-neutral-300 text-sm ml-2`}>
                {formatBookingDate(nextBooking.resolvedBookingDay)}
              </Text>
            </View>

            <View style={tw`flex-row items-center mt-3`}>
              <Clock3 size={15} color="#737373" />
              <Text style={tw`text-neutral-300 text-sm ml-2`}>
                {nextBooking.slot.startTime} – {nextBooking.slot.endTime}
              </Text>
            </View>

            <View style={tw`flex-row items-center mt-3`}>
              <MapPin size={15} color="#737373" />
              <Text style={tw`text-neutral-300 text-sm ml-2`}>
                {nextBooking.branch.name}
              </Text>
            </View>
          </View>
        ) : (
          <Empty message="No upcoming booking." />
        )}
      </Card>

      {/* FITNESS PROGRESS */}
      <Card>
        <SectionTitle
          icon={<Scale size={22} color="#A3E635" />}
          title="Fitness Progress"
          subtitle="Based on your latest fitness assessment."
          right={
            latestFitness ? (
              <Text style={tw`text-neutral-500 text-xs`}>
                {formatDate(latestFitness.assessmentDate)}
              </Text>
            ) : null
          }
        />

        {latestFitness ? (
          <View style={tw`mt-6`}>
            <View style={tw`bg-neutral-900 rounded-2xl p-4`}>
              <Text style={tw`text-neutral-500 text-xs`}>Weight</Text>
              <Text style={tw`text-white text-2xl font-bold mt-2`}>
                {metricValue(latestFitness.weight, "kg")}
              </Text>

              {weightChange !== null && (
                <View style={tw`flex-row items-center mt-2`}>
                  {weightChange < 0 ? (
                    <TrendingDown size={13} color="#34D399" />
                  ) : (
                    <TrendingUp size={13} color="#FBBF24" />
                  )}
                  <Text style={tw`text-neutral-400 text-xs ml-1`}>
                    {weightChange > 0 ? "+" : ""}
                    {weightChange} kg from previous
                  </Text>
                </View>
              )}
            </View>

            <View style={tw`flex-row mt-3`}>
              <View style={tw`flex-1 bg-neutral-900 rounded-2xl p-4 mr-2`}>
                <Text style={tw`text-neutral-500 text-xs`}>Body Fat</Text>
                <Text style={tw`text-white text-2xl font-bold mt-2`}>
                  {metricValue(latestFitness.bodyFatPercentage, "%")}
                </Text>
                {bodyFatChange !== null && (
                  <Text style={tw`text-neutral-400 text-xs mt-2`}>
                    {bodyFatChange > 0 ? "+" : ""}
                    {bodyFatChange}% from previous
                  </Text>
                )}
              </View>

              <View style={tw`flex-1 bg-neutral-900 rounded-2xl p-4 ml-2`}>
                <Text style={tw`text-neutral-500 text-xs`}>BMI</Text>
                <Text style={tw`text-white text-2xl font-bold mt-2`}>
                  {latestFitness.bmi ?? "—"}
                </Text>
                <Text style={tw`text-neutral-500 text-xs mt-2`}>
                  Latest recorded value
                </Text>
              </View>
            </View>
          </View>
        ) : (
          <Empty
            icon={<Target size={28} color="#404040" />}
            message="No fitness assessment recorded yet."
          />
        )}
      </Card>

      {/* NUTRITION PROGRESS */}
      <Card>
        <SectionTitle
          icon={<Apple size={22} color="#34D399" />}
          title="Nutrition Progress"
          subtitle="Today’s food log compared with your active nutrition plan."
        />

        <TouchableOpacity
          activeOpacity={0.9}
          onPress={() => router.push(FOOD_LOG_ROUTE as any)}
          style={tw`mt-5 bg-lime-400 h-12 rounded-2xl justify-center items-center flex-row`}
        >
          <Flame size={18} color="#000" />
          <Text style={tw`text-black font-bold ml-2`}>Log Food</Text>
        </TouchableOpacity>

        {nutritionPlan && dashboard ? (
          <View style={tw`mt-6`}>
            <ProgressRow
              label="Calories"
              current={dashboard.nutrition.logged.calories}
              target={nutritionPlan.targetCalories}
              unit="kcal"
              progress={nutritionProgress?.calories ?? 0}
              barColor="#A3E635"
            />
            <ProgressRow
              label="Protein"
              current={dashboard.nutrition.logged.protein}
              target={nutritionPlan.targetProtein}
              unit="g"
              progress={nutritionProgress?.protein ?? 0}
              barColor="#60A5FA"
            />
            <ProgressRow
              label="Carbs"
              current={dashboard.nutrition.logged.carbs}
              target={nutritionPlan.targetCarbs}
              unit="g"
              progress={nutritionProgress?.carbs ?? 0}
              barColor="#FBBF24"
            />
            <ProgressRow
              label="Fat"
              current={dashboard.nutrition.logged.fat}
              target={nutritionPlan.targetFat}
              unit="g"
              progress={nutritionProgress?.fat ?? 0}
              barColor="#A78BFA"
            />

            <View style={tw`flex-row border-t border-neutral-900 pt-4`}>
              <Text style={tw`text-neutral-500 text-xs mr-4`}>
                {dashboard.nutrition.mealCount} meals logged
              </Text>
              <Text style={tw`text-neutral-500 text-xs`}>
                {dashboard.nutrition.foodItemCount} food items
              </Text>
            </View>
          </View>
        ) : (
          <Empty
            icon={<Apple size={28} color="#404040" />}
            message="No active nutrition plan found."
          />
        )}
      </Card>

      {/* TODAY'S WORKOUT */}
      <Card>
        <SectionTitle
          icon={<Dumbbell size={22} color="#FB923C" />}
          title="Today’s Workout"
          subtitle="Today’s workout is selected from the active plan cycle."
        />

        {todayWorkout ? (
          <View style={tw`mt-6`}>
            <View
              style={tw`flex-row items-center justify-between bg-neutral-900 border border-orange-900 rounded-2xl p-4`}
            >
              <View style={tw`flex-1 pr-3`}>
                <Text style={tw`text-orange-300 text-xs uppercase tracking-widest`}>
                  {todayWorkout.planTitle}
                </Text>
                <Text style={tw`text-white text-xl font-semibold mt-2`}>
                  {todayWorkout.dayName}
                </Text>
              </View>

              <View style={tw`bg-neutral-800 px-3 py-1.5 rounded-full`}>
                <Text style={tw`text-neutral-300 text-xs font-medium`}>
                  {todayWorkout.exerciseCount} exercises
                </Text>
              </View>
            </View>

            <View style={tw`mt-4`}>
              {todayWorkout.exercises.slice(0, 6).map((exercise, index) => (
                <View
                  key={exercise.id}
                  style={tw`flex-row items-start bg-neutral-900 border border-neutral-800 rounded-2xl p-4 mb-3`}
                >
                  <View
                    style={tw`w-8 h-8 rounded-lg bg-neutral-800 items-center justify-center mr-3`}
                  >
                    <Text style={tw`text-orange-300 text-xs font-semibold`}>
                      {index + 1}
                    </Text>
                  </View>

                  <View style={tw`flex-1`}>
                    <Text style={tw`text-white font-medium`}>
                      {exercise.exerciseName}
                    </Text>
                    <Text style={tw`text-neutral-500 text-xs mt-2`}>
                      {exercise.sets ?? "—"} sets · {exercise.reps ?? "—"} reps
                      {exercise.weight !== null && ` · ${exercise.weight} kg`}
                    </Text>
                  </View>
                </View>
              ))}
            </View>

            <TouchableOpacity
              activeOpacity={0.9}
              onPress={() => router.push(WORKOUT_ROUTE as any)}
              style={tw`mt-1 h-12 rounded-2xl border border-orange-900 justify-center items-center flex-row`}
            >
              <Text style={tw`text-orange-300 font-semibold`}>
                View Full Workout
              </Text>
              <ChevronRight size={16} color="#FDBA74" />
            </TouchableOpacity>
          </View>
        ) : (
          <Empty
            icon={<Dumbbell size={30} color="#404040" />}
            message="No active workout plan is available today."
          />
        )}
      </Card>
    </ScrollView>
  );
}