import { supabase, isSupabaseConfigured } from '../supabase';
import { toFriendlyErrorMessage } from '../../utils';
import type {
  AdminUser,
  AdminOverviewStats,
  CustomerRecord,
  RiderWithStats,
  RiderVerificationStatus,
  RiderVerificationDocument,
  Order,
  OrderStatus,
  Dispute,
  DisputeStatus,
  DisputeCategory,
  DisputeUpdate,
  AdminAuditLog,
  SystemMetricsData,
  ManualTopupRequestRecord,
  AdminForwardedMomoReceipt,
  OrderRatingRecord,
  CustomerExperienceFeedback
} from '../../types';

export interface TripFilterOptions {
  page?: number;
  pageSize?: number;
  status?: 'all' | OrderStatus;
  riderId?: string;
  search?: string;
  dateRange?: 'all' | 'today' | '7days' | '30days';
}

export interface TripsQueryResult {
  trips: Order[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AnalyticsSummary {
  dailyTrips: { date: string; label: string; count: number; completed: number; cancelled: number }[];
  weeklyTrips: { week: string; label: string; count: number }[];
  monthlyTrips: { month: string; label: string; count: number }[];
  completedCount: number;
  cancelledCount: number;
  completionRatePercent: number;
  tripsByArea: { area: string; count: number }[];
  topRiders: { riderName: string; completedCount: number }[];
  avgAcceptanceTimeMinutes: number | null;
  avgCompletionTimeMinutes: number | null;
}

export const adminService = {
  /**
   * Check whether current Supabase session belongs to an authorized administrator
   */
  async checkIsAdmin(): Promise<{ isAdmin: boolean; adminUser: AdminUser | null; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { isAdmin: false, adminUser: null, error: 'Supabase is not configured.' };
    }

    try {
      const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
      if (sessionErr || !sessionData?.session?.user) {
        return { isAdmin: false, adminUser: null };
      }

      const user = sessionData.session.user;

      // 1. Try get_current_admin RPC first (SECURITY DEFINER, immune to RLS recursion)
      try {
        const { data: rpcAdminData, error: rpcAdminErr } = await supabase.rpc('get_current_admin');
        if (!rpcAdminErr && rpcAdminData?.isAdmin && rpcAdminData.adminUser) {
          const u = rpcAdminData.adminUser;
          return {
            isAdmin: true,
            adminUser: {
              id: u.id,
              userId: u.userId || u.user_id,
              email: u.email,
              role: u.role,
              createdAt: u.createdAt || u.created_at,
              updatedAt: u.updatedAt || u.updated_at
            }
          };
        }
      } catch {
        // RPC not deployed yet, continue
      }

      // 2. Direct query against admin_users table
      const { data: adminRecord, error: adminErr } = await supabase
        .from('admin_users')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (adminRecord) {
        return {
          isAdmin: true,
          adminUser: {
            id: adminRecord.id,
            userId: adminRecord.user_id,
            email: adminRecord.email,
            role: adminRecord.role,
            createdAt: adminRecord.created_at,
            updatedAt: adminRecord.updated_at
          }
        };
      }

      // 3. Fallback: verify via is_admin RPC function
      try {
        const { data: rpcIsAdmin, error: rpcErr } = await supabase.rpc('is_admin', { p_user_id: user.id });
        if (!rpcErr && rpcIsAdmin) {
          return {
            isAdmin: true,
            adminUser: {
              id: user.id,
              userId: user.id,
              email: user.email || '',
              role: 'super_admin',
              createdAt: user.created_at,
              updatedAt: new Date().toISOString()
            }
          };
        }
      } catch {
        // RPC check failed or not deployed
      }

      if (adminErr) {
        console.error('checkIsAdmin error:', adminErr);
      }

      return { isAdmin: false, adminUser: null };
    } catch (err: unknown) {
      const error = err as Error;
      return { isAdmin: false, adminUser: null, error: error.message };
    }
  },

  /**
   * Dedicated Admin Login
   * Strictly validates that the authenticated account exists in public.admin_users
   */
  async loginAdmin(
    email: string,
    password: string
  ): Promise<{ success: boolean; admin?: AdminUser; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return {
        success: false,
        error: 'Sign-in is temporarily unavailable. Please try again shortly.'
      };
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      return { success: false, error: 'Wrong login details' };
    }

    if (cleanEmail.startsWith('rider_') && cleanEmail.endsWith('@okadabook.com')) {
      return {
        success: false,
        error: 'Wrong login details'
      };
    }

    try {
      const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password
      });

      if (authErr) {
        return {
          success: false,
          error: 'Wrong login details'
        };
      }

      const user = authData.user;
      if (!user) {
        return { success: false, error: 'Wrong login details' };
      }

      let adminUser: AdminUser | null = null;

      // Try get_current_admin RPC first (bypasses RLS recursion)
      try {
        const { data: rpcAdminData, error: rpcAdminErr } = await supabase.rpc('get_current_admin');
        if (!rpcAdminErr && rpcAdminData?.isAdmin && rpcAdminData.adminUser) {
          const u = rpcAdminData.adminUser;
          adminUser = {
            id: u.id,
            userId: u.userId || u.user_id,
            email: u.email,
            role: u.role,
            createdAt: u.createdAt || u.created_at,
            updatedAt: u.updatedAt || u.updated_at
          };
        }
      } catch {
        // Continue
      }

      if (!adminUser) {
        const { data: adminRecord } = await supabase
          .from('admin_users')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();

        if (adminRecord) {
          adminUser = {
            id: adminRecord.id,
            userId: adminRecord.user_id,
            email: adminRecord.email,
            role: adminRecord.role,
            createdAt: adminRecord.created_at,
            updatedAt: adminRecord.updated_at
          };
        } else {
          try {
            const { data: rpcIsAdmin, error: rpcErr } = await supabase.rpc('is_admin', { p_user_id: user.id });
            if (!rpcErr && rpcIsAdmin) {
              adminUser = {
                id: user.id,
                userId: user.id,
                email: user.email || cleanEmail,
                role: 'super_admin',
                createdAt: user.created_at,
                updatedAt: new Date().toISOString()
              };
            }
          } catch {
            // RPC check failed
          }
        }
      }

      if (!adminUser) {
        await supabase.auth.signOut();
        return {
          success: false,
          error: 'Wrong login details'
        };
      }

      return { success: true, admin: adminUser };
    } catch {
      return { success: false, error: 'Wrong login details' };
    }
  },

  /**
   * Admin Logout
   */
  async logoutAdmin(): Promise<void> {
    if (supabase) {
      await supabase.auth.signOut();
    }
  },

  /**
   * Request a Supabase email password-reset link for an administrator.
   * Always resolves as success to prevent account enumeration.
   */
  async requestAdminPasswordReset(email: string): Promise<{ success: boolean }> {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!isSupabaseConfigured || !supabase || !cleanEmail) {
      return { success: true };
    }
    try {
      const redirectTo =
        typeof window !== 'undefined' ? `${window.location.origin}/portal/login?mode=recovery` : undefined;
      await supabase.auth.resetPasswordForEmail(cleanEmail, { redirectTo });
    } catch {
      // Intentionally silent — identical response for every email
    }
    return { success: true };
  },

  /**
   * Complete administrator password recovery after clicking the emailed reset link
   */
  async completeAdminPasswordReset(newPassword: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }
    if (!newPassword || newPassword.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters.' };
    }
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not update your password. Your reset link may have expired.')
        };
      }
      return { success: true };
    } catch {
      return { success: false, error: 'We could not update your password. Please try again.' };
    }
  },

  /**
   * Log administrative action to public.admin_audit_logs
   */
  async logAdminAction(
    action: string,
    targetType: string,
    targetId?: string | null,
    reason?: string | null,
    metadata?: Record<string, unknown>
  ): Promise<void> {
    if (!isSupabaseConfigured || !supabase) return;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData?.session?.user;
      if (!user) return;

      await supabase.from('admin_audit_logs').insert({
        admin_user_id: user.id,
        admin_email: user.email || 'admin@okadabook.com',
        action,
        target_type: targetType,
        target_id: targetId || null,
        reason: reason || null,
        metadata: metadata || {}
      });
    } catch {
      // Audit log failures should not block the main workflow
    }
  },

  /**
   * Fetch comprehensive Admin Overview Metrics
   */
  async getAdminMetrics(): Promise<AdminOverviewStats> {
    const defaultStats: AdminOverviewStats = {
      totalOrders: 0,
      pendingOrders: 0,
      acceptedOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      todayOrders: 0,
      weekOrders: 0,
      monthOrders: 0,
      totalRiders: 0,
      onlineRiders: 0,
      offlineRiders: 0,
      verifiedRiders: 0,
      pendingRiders: 0,
      rejectedRiders: 0,
      suspendedRiders: 0,
      totalCustomers: 0,
      totalDisputes: 0,
      openDisputes: 0,
      totalDepositRequests: 0,
      pendingDepositRequests: 0,
      approvedDepositRequests: 0,
      depositRidersCount: 0,
      pendingDepositRidersCount: 0,
      avgAcceptanceSeconds: null,
      avgCompletionSeconds: null
    };

    if (!isSupabaseConfigured || !supabase) return defaultStats;

    try {
      // Query deposit requests in parallel so deposit rider counts are always fresh even if RPC is older
      const [rpcRes, topupsRes] = await Promise.all([
        supabase.rpc('get_admin_metrics'),
        supabase.from('manual_topup_requests').select('id, rider_id, status')
      ]);

      const topupRows = Array.isArray(topupsRes.data) ? topupsRes.data : [];
      const totalDepositRequests = topupRows.length;
      const pendingDepositRows = topupRows.filter((t) => t.status === 'pending');
      const pendingDepositRequests = pendingDepositRows.length;
      const approvedDepositRequests = topupRows.filter((t) => t.status === 'approved').length;
      const depositRidersCount = new Set(topupRows.map((t) => t.rider_id).filter(Boolean)).size;
      const pendingDepositRidersCount = new Set(pendingDepositRows.map((t) => t.rider_id).filter(Boolean)).size;

      // 1. Try RPC function
      const { data: rpcData, error: rpcErr } = rpcRes;
      if (!rpcErr && rpcData?.success && rpcData.metrics) {
        const m = rpcData.metrics;
        return {
          totalOrders: Number(m.totalOrders) || 0,
          pendingOrders: Number(m.pendingOrders) || 0,
          acceptedOrders: Number(m.acceptedOrders) || 0,
          completedOrders: Number(m.completedOrders) || 0,
          cancelledOrders: Number(m.cancelledOrders) || 0,
          todayOrders: Number(m.todayOrders) || 0,
          weekOrders: Number(m.weekOrders) || 0,
          monthOrders: Number(m.monthOrders) || 0,
          totalRiders: Number(m.totalRiders) || 0,
          onlineRiders: Number(m.onlineRiders) || 0,
          offlineRiders: Number(m.offlineRiders) || 0,
          verifiedRiders: Number(m.verifiedRiders) || 0,
          pendingRiders: Number(m.pendingRiders) || 0,
          rejectedRiders: Number(m.rejectedRiders) || 0,
          suspendedRiders: Number(m.suspendedRiders) || 0,
          totalCustomers: Number(m.totalCustomers) || 0,
          totalDisputes: Number(m.totalDisputes) || 0,
          openDisputes: Number(m.openDisputes) || 0,
          totalDepositRequests: m.totalDepositRequests != null ? Number(m.totalDepositRequests) : totalDepositRequests,
          pendingDepositRequests: m.pendingDepositRequests != null ? Number(m.pendingDepositRequests) : pendingDepositRequests,
          approvedDepositRequests: m.approvedDepositRequests != null ? Number(m.approvedDepositRequests) : approvedDepositRequests,
          depositRidersCount: m.depositRidersCount != null ? Number(m.depositRidersCount) : depositRidersCount,
          pendingDepositRidersCount: m.pendingDepositRidersCount != null ? Number(m.pendingDepositRidersCount) : pendingDepositRidersCount,
          avgAcceptanceSeconds: m.avgAcceptanceSeconds ? Number(m.avgAcceptanceSeconds) : null,
          avgCompletionSeconds: m.avgCompletionSeconds ? Number(m.avgCompletionSeconds) : null
        };
      }

      // 2. Direct aggregation fallback
      const now = new Date();
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const weekStart = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

      const [ordersRes, ridersRes, disputesRes] = await Promise.all([
        supabase.from('orders').select('id, status, customer_phone, created_at, accepted_at, completed_at'),
        supabase.from('riders').select('id, is_available, verification_status'),
        supabase.from('disputes').select('id, status')
      ]);

      const orders = ordersRes.data || [];
      const riders = ridersRes.data || [];
      const disputes = Array.isArray(disputesRes.data) ? disputesRes.data : [];

      const uniqueCustomers = new Set(orders.map((o) => o.customer_phone)).size;
      const verifiedRiders = riders.filter((r) => r.verification_status === 'approved').length;
      const pendingRiders = riders.filter((r) => !r.verification_status || r.verification_status === 'pending').length;
      const rejectedRiders = riders.filter((r) => r.verification_status === 'rejected').length;
      const suspendedRiders = riders.filter((r) => r.verification_status === 'suspended').length;
      const onlineRiders = riders.filter((r) => r.is_available).length;

      // Acceptance & completion time calculation
      let totalAcceptanceSec = 0;
      let acceptanceCount = 0;
      let totalCompletionSec = 0;
      let completionCount = 0;

      orders.forEach((o) => {
        if (o.accepted_at && o.created_at) {
          const diff = (new Date(o.accepted_at).getTime() - new Date(o.created_at).getTime()) / 1000;
          if (diff >= 0 && diff < 86400) {
            totalAcceptanceSec += diff;
            acceptanceCount++;
          }
        }
        if (o.completed_at && o.accepted_at) {
          const diff = (new Date(o.completed_at).getTime() - new Date(o.accepted_at).getTime()) / 1000;
          if (diff >= 0 && diff < 86400) {
            totalCompletionSec += diff;
            completionCount++;
          }
        }
      });

      return {
        totalOrders: orders.length,
        pendingOrders: orders.filter((o) => o.status === 'pending').length,
        acceptedOrders: orders.filter((o) => o.status === 'accepted').length,
        completedOrders: orders.filter((o) => o.status === 'completed').length,
        cancelledOrders: orders.filter((o) => o.status === 'cancelled').length,
        todayOrders: orders.filter((o) => o.created_at >= todayStart).length,
        weekOrders: orders.filter((o) => o.created_at >= weekStart).length,
        monthOrders: orders.filter((o) => o.created_at >= monthStart).length,
        totalRiders: riders.length,
        onlineRiders,
        offlineRiders: riders.length - onlineRiders,
        verifiedRiders,
        pendingRiders,
        rejectedRiders,
        suspendedRiders,
        totalCustomers: uniqueCustomers,
        totalDisputes: disputes.length,
        openDisputes: disputes.filter((d) => d.status === 'open' || d.status === 'investigating').length,
        totalDepositRequests,
        pendingDepositRequests,
        approvedDepositRequests,
        depositRidersCount,
        pendingDepositRidersCount,
        avgAcceptanceSeconds: acceptanceCount > 0 ? Math.round(totalAcceptanceSec / acceptanceCount) : null,
        avgCompletionSeconds: completionCount > 0 ? Math.round(totalCompletionSec / completionCount) : null
      };
    } catch {
      return defaultStats;
    }
  },

  /**
   * Fetch paginated trips with advanced filters
   */
  async getTrips(options: TripFilterOptions = {}): Promise<TripsQueryResult> {
    const {
      page = 1,
      pageSize = 15,
      status = 'all',
      riderId,
      search,
      dateRange = 'all'
    } = options;

    if (!isSupabaseConfigured || !supabase) {
      return { trips: [], totalCount: 0, page, pageSize, totalPages: 0 };
    }

    try {
      let query = supabase
        .from('orders')
        .select(`
          id,
          order_reference,
          customer_phone,
          order_type,
          order_description,
          voice_recording_path,
          customer_comment,
          status,
          rider_id,
          accepted_at,
          completed_at,
          created_at,
          updated_at
        `, { count: 'exact' });

      if (status !== 'all') {
        query = query.eq('status', status);
      }

      if (riderId) {
        query = query.eq('rider_id', riderId);
      }

      if (search && search.trim()) {
        const q = search.trim();
        const digits = q.replace(/[^\d+]/g, '').replace(/^\+/, '');
        const normDigits = digits.startsWith('233') && digits.length === 12 ? '0' + digits.slice(3) : digits;
        if (/^0\d{9}$/.test(normDigits)) {
          const spaced = `${normDigits.slice(0, 3)} ${normDigits.slice(3, 6)} ${normDigits.slice(6)}`;
          query = query.or(
            `order_reference.ilike.%${q}%,customer_phone.ilike.%${q}%,customer_phone.ilike.%${normDigits}%,customer_phone.ilike.%${spaced}%`
          );
        } else {
          query = query.or(`order_reference.ilike.%${q}%,customer_phone.ilike.%${q}%`);
        }
      }

      if (dateRange !== 'all') {
        const now = new Date();
        let startDate: Date;
        if (dateRange === 'today') {
          startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        } else if (dateRange === '7days') {
          startDate = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
        } else {
          startDate = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
        }
        query = query.gte('created_at', startDate.toISOString());
      }

      const offset = (page - 1) * pageSize;
      query = query
        .order('created_at', { ascending: false })
        .range(offset, offset + pageSize - 1);

      const { data, count, error } = await query;

      if (error || !data) {
        return { trips: [], totalCount: 0, page, pageSize, totalPages: 0 };
      }

      // Fetch rider metadata for mapped riders in this batch
      const riderIds = Array.from(new Set(data.map((d) => d.rider_id).filter(Boolean)));
      const riderMap = new Map<string, { name: string; phone: string; area: string }>();

      if (riderIds.length > 0) {
        const { data: ridersData } = await supabase
          .from('riders')
          .select('id, full_name, phone_number, operating_area')
          .in('id', riderIds);

        ridersData?.forEach((r) => {
          riderMap.set(r.id, {
            name: r.full_name,
            phone: r.phone_number,
            area: r.operating_area
          });
        });
      }

      const trips: Order[] = data.map((o) => {
        const riderInfo = o.rider_id ? riderMap.get(o.rider_id) : undefined;
        return {
          id: o.id,
          orderReference: o.order_reference,
          customerPhone: o.customer_phone,
          orderType: o.order_type as 'text' | 'voice',
          requestDescription: o.order_description,
          voiceRecordingPath: o.voice_recording_path,
          customerComment: (o as Record<string, unknown>).customer_comment as string | null ?? null,
          status: o.status,
          riderId: o.rider_id,
          riderName: riderInfo?.name,
          riderPhone: riderInfo?.phone,
          operatingArea: riderInfo?.area,
          acceptedAt: o.accepted_at,
          completedAt: o.completed_at,
          createdAt: o.created_at,
          updatedAt: o.updated_at
        };
      });

      const totalCount = count || 0;
      const totalPages = Math.ceil(totalCount / pageSize);

      return {
        trips,
        totalCount,
        page,
        pageSize,
        totalPages
      };
    } catch {
      return { trips: [], totalCount: 0, page, pageSize, totalPages: 0 };
    }
  },

  /**
   * Fetch all orders (backward compatibility)
   */
  async getAllOrders(): Promise<Order[]> {
    const res = await this.getTrips({ page: 1, pageSize: 100 });
    return res.trips;
  },

  /**
   * Compute comprehensive trip analytics from real database orders
   */
  async getTripAnalytics(): Promise<AnalyticsSummary> {
    const emptySummary: AnalyticsSummary = {
      dailyTrips: [],
      weeklyTrips: [],
      monthlyTrips: [],
      completedCount: 0,
      cancelledCount: 0,
      completionRatePercent: 0,
      tripsByArea: [],
      topRiders: [],
      avgAcceptanceTimeMinutes: null,
      avgCompletionTimeMinutes: null
    };

    if (!isSupabaseConfigured || !supabase) return emptySummary;

    try {
      const [ordersRes, ridersRes] = await Promise.all([
        supabase
          .from('orders')
          .select('id, status, rider_id, created_at, accepted_at, completed_at')
          .order('created_at', { ascending: true }),
        supabase.from('riders').select('id, full_name, operating_area')
      ]);

      const orders = ordersRes.data || [];
      const riders = ridersRes.data || [];

      const riderMap = new Map<string, { name: string; area: string }>();
      riders.forEach((r) => riderMap.set(r.id, { name: r.full_name, area: r.operating_area }));

      // 1. Completion & Cancellation
      let completedCount = 0;
      let cancelledCount = 0;
      let totalAcceptanceSec = 0;
      let acceptanceCount = 0;
      let totalCompletionSec = 0;
      let completionCount = 0;

      const riderCompletedMap = new Map<string, number>();
      const areaCountMap = new Map<string, number>();
      const dailyMap = new Map<string, { count: number; completed: number; cancelled: number }>();
      const weeklyMap = new Map<string, number>();
      const monthlyMap = new Map<string, number>();

      orders.forEach((o) => {
        if (o.status === 'completed') completedCount++;
        if (o.status === 'cancelled') cancelledCount++;

        // Rider performance
        if (o.rider_id && o.status === 'completed') {
          riderCompletedMap.set(o.rider_id, (riderCompletedMap.get(o.rider_id) || 0) + 1);
        }

        // Operating area
        if (o.rider_id) {
          const area = riderMap.get(o.rider_id)?.area || 'Unassigned';
          areaCountMap.set(area, (areaCountMap.get(area) || 0) + 1);
        }

        // Acceptance time
        if (o.accepted_at && o.created_at) {
          const diff = (new Date(o.accepted_at).getTime() - new Date(o.created_at).getTime()) / 1000;
          if (diff >= 0 && diff < 86400) {
            totalAcceptanceSec += diff;
            acceptanceCount++;
          }
        }

        // Completion time
        if (o.completed_at && o.accepted_at) {
          const diff = (new Date(o.completed_at).getTime() - new Date(o.accepted_at).getTime()) / 1000;
          if (diff >= 0 && diff < 86400) {
            totalCompletionSec += diff;
            completionCount++;
          }
        }

        // Daily grouping (YYYY-MM-DD)
        const dateKey = o.created_at.slice(0, 10);
        const dayStats = dailyMap.get(dateKey) || { count: 0, completed: 0, cancelled: 0 };
        dayStats.count++;
        if (o.status === 'completed') dayStats.completed++;
        if (o.status === 'cancelled') dayStats.cancelled++;
        dailyMap.set(dateKey, dayStats);

        // Monthly grouping (YYYY-MM)
        const monthKey = o.created_at.slice(0, 7);
        monthlyMap.set(monthKey, (monthlyMap.get(monthKey) || 0) + 1);

        // Weekly grouping (approximate week)
        const dateObj = new Date(o.created_at);
        const weekKey = `${dateObj.getFullYear()}-W${Math.ceil(dateObj.getDate() / 7)}`;
        weeklyMap.set(weekKey, (weeklyMap.get(weekKey) || 0) + 1);
      });

      // Daily list: last 7 days or existing entries
      const dailyTrips = Array.from(dailyMap.entries())
        .slice(-14)
        .map(([date, stats]) => ({
          date,
          label: new Date(date).toLocaleDateString([], { month: 'short', day: 'numeric' }),
          count: stats.count,
          completed: stats.completed,
          cancelled: stats.cancelled
        }));

      // Weekly list
      const weeklyTrips = Array.from(weeklyMap.entries())
        .slice(-8)
        .map(([week, count]) => ({
          week,
          label: week,
          count
        }));

      // Monthly list
      const monthlyTrips = Array.from(monthlyMap.entries())
        .slice(-6)
        .map(([month, count]) => ({
          month,
          label: new Date(month + '-01').toLocaleDateString([], { month: 'short', year: 'numeric' }),
          count
        }));

      // Area distribution
      const tripsByArea = Array.from(areaCountMap.entries())
        .map(([area, count]) => ({ area, count }))
        .sort((a, b) => b.count - a.count);

      // Top riders
      const topRiders = Array.from(riderCompletedMap.entries())
        .map(([riderId, count]) => ({
          riderName: riderMap.get(riderId)?.name || `Rider ${riderId.slice(0, 6)}`,
          completedCount: count
        }))
        .sort((a, b) => b.completedCount - a.completedCount)
        .slice(0, 5);

      const totalFinished = completedCount + cancelledCount;
      const completionRatePercent = totalFinished > 0 ? Math.round((completedCount / totalFinished) * 100) : 0;

      return {
        dailyTrips,
        weeklyTrips,
        monthlyTrips,
        completedCount,
        cancelledCount,
        completionRatePercent,
        tripsByArea,
        topRiders,
        avgAcceptanceTimeMinutes: acceptanceCount > 0 ? Math.round(totalAcceptanceSec / acceptanceCount / 60) : null,
        avgCompletionTimeMinutes: completionCount > 0 ? Math.round(totalCompletionSec / completionCount / 60) : null
      };
    } catch {
      return emptySummary;
    }
  },

  /**
   * Fetch all registered riders with verification status & statistics
   */
  async getAllRiders(): Promise<RiderWithStats[]> {
    if (!isSupabaseConfigured || !supabase) return [];

    try {
      // 1. Try secure RPC function first (SECURITY DEFINER, immune to RLS restrictions)
      try {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('admin_get_all_riders');
        if (!rpcErr && Array.isArray(rpcData)) {
          return rpcData.map((r: Record<string, unknown>) => {
            let photoUrl: string | null = null;
            if (r.profile_photo_path) {
              const { data } = supabase!.storage.from('rider-profiles').getPublicUrl(r.profile_photo_path as string);
              photoUrl = data.publicUrl;
            }

            return {
              id: r.id as string,
              userId: r.user_id as string,
              fullName: r.full_name as string,
              phoneNumber: r.phone_number as string,
              motorcycleRegistration: r.motorcycle_registration as string,
              motorcycleModel: r.motorcycle_model as string,
              motorcycleColour: r.motorcycle_colour as string,
              operatingArea: r.operating_area as string,
              averageRating: r.average_rating != null ? Number(r.average_rating) : null,
              totalRatings: Number(r.total_ratings) || 0,
              walletBalance: Number(r.wallet_balance) || 0,
              freeRidesRemaining: r.free_rides_remaining != null ? Number(r.free_rides_remaining) : 2,
              profilePhotoPath: (r.profile_photo_path as string) || null,
              profilePhotoUrl: photoUrl,
              isAvailable: Boolean(r.is_available),
              canDeliverParcels: Boolean(r.can_deliver_parcels),
              referredBy: (r.referred_by as string) || null,
              verificationStatus: ((r.verification_status as string) || 'pending') as RiderVerificationStatus,
              verificationSubmittedAt: (r.verification_submitted_at as string) || null,
              verifiedAt: (r.verified_at as string) || null,
              verifiedBy: (r.verified_by as string) || null,
              verificationNotes: (r.verification_notes as string) || null,
              totalCompletedRides: Number(r.total_completed_rides) || 0,
              createdAt: r.created_at as string,
              updatedAt: r.updated_at as string
            };
          });
        }
        if (rpcErr) {
          console.warn('admin_get_all_riders RPC notice (falling back to direct query):', rpcErr.message);
        }
      } catch (rpcEx) {
        console.warn('admin_get_all_riders RPC error:', rpcEx);
      }

      // 2. Direct fallback query against public.riders
      const [ridersRes, ordersRes] = await Promise.all([
        supabase.from('riders').select('*').order('created_at', { ascending: false }),
        supabase.from('orders').select('rider_id, status').eq('status', 'completed')
      ]);

      if (ridersRes.error) {
        console.error('Failed to fetch public.riders:', ridersRes.error);
        return [];
      }
      if (!ridersRes.data) return [];

      const completedOrders = ordersRes.data || [];
      const completedCountMap = new Map<string, number>();

      completedOrders.forEach((o) => {
        if (o.rider_id) {
          completedCountMap.set(o.rider_id, (completedCountMap.get(o.rider_id) || 0) + 1);
        }
      });

      return ridersRes.data.map((r) => {
        let photoUrl: string | null = null;
        if (r.profile_photo_path) {
          const { data } = supabase!.storage.from('rider-profiles').getPublicUrl(r.profile_photo_path);
          photoUrl = data.publicUrl;
        }

        return {
          id: r.id,
          userId: r.user_id,
          fullName: r.full_name,
          phoneNumber: r.phone_number,
          motorcycleRegistration: r.motorcycle_registration,
          motorcycleModel: r.motorcycle_model,
          motorcycleColour: r.motorcycle_colour,
          operatingArea: r.operating_area,
          averageRating: (r as Record<string, unknown>).average_rating != null ? Number((r as Record<string, unknown>).average_rating) : null,
          totalRatings: Number((r as Record<string, unknown>).total_ratings) || 0,
          walletBalance: Number((r as Record<string, unknown>).wallet_balance) || 0,
          freeRidesRemaining: (r as Record<string, unknown>).free_rides_remaining != null ? Number((r as Record<string, unknown>).free_rides_remaining) : 2,
          profilePhotoPath: r.profile_photo_path,
          profilePhotoUrl: photoUrl,
          isAvailable: r.is_available,
          canDeliverParcels: Boolean((r as Record<string, unknown>).can_deliver_parcels),
          referredBy: ((r as Record<string, unknown>).referred_by as string | null) || null,
          verificationStatus: (r.verification_status || 'pending') as RiderVerificationStatus,
          verificationSubmittedAt: r.verification_submitted_at,
          verifiedAt: r.verified_at,
          verifiedBy: r.verified_by,
          verificationNotes: r.verification_notes,
          totalCompletedRides: completedCountMap.get(r.id) || 0,
          createdAt: r.created_at,
          updatedAt: r.updated_at
        };
      });
    } catch (err) {
      console.error('getAllRiders exception:', err);
      return [];
    }
  },

  /**
   * Update a rider's verification status (approve, reject, suspend)
   */
  async updateRiderVerification(
    riderId: string,
    status: RiderVerificationStatus,
    notes?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Database connection unavailable.' };
    }

    try {
      // 1. Try RPC function
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('admin_set_rider_verification', {
        p_rider_id: riderId,
        p_status: status,
        p_notes: notes || null
      });

      if (!rpcErr && rpcRes?.success) {
        return { success: true };
      }

      // 2. Direct fallback update
      const { data: sessionData } = await supabase.auth.getSession();
      const adminUserId = sessionData?.session?.user?.id;

      const updatePayload: Record<string, unknown> = {
        verification_status: status,
        verification_notes: notes || null,
        updated_at: new Date().toISOString()
      };

      if (status === 'approved') {
        updatePayload.verified_at = new Date().toISOString();
        if (adminUserId) updatePayload.verified_by = adminUserId;
      } else if (status === 'suspended' || status === 'rejected') {
        updatePayload.is_available = false;
      }

      const { error } = await supabase
        .from('riders')
        .update(updatePayload)
        .eq('id', riderId);

      if (error) {
        return { success: false, error: error.message };
      }

      // Record audit log
      await this.logAdminAction(
        `rider_verification_${status}`,
        'rider',
        riderId,
        notes,
        { newStatus: status }
      );

      return { success: true };
    } catch (err: unknown) {
      const error = err as Error;
      return { success: false, error: error.message };
    }
  },

  /**
   * Grant or revoke a rider's permission to accept parcel delivery orders
   */
  async setRiderParcelEligibility(
    riderId: string,
    canDeliverParcels: boolean
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }

    try {
      // 1. Try admin RPC first
      const { data: rpcRes, error: rpcErr } = await supabase.rpc(
        'admin_set_rider_parcel_eligibility',
        {
          p_rider_id: riderId,
          p_can_deliver_parcels: canDeliverParcels
        }
      );

      if (!rpcErr && rpcRes?.success) {
        await this.logAdminAction(
          canDeliverParcels ? 'rider_parcel_approved' : 'rider_parcel_revoked',
          'rider',
          riderId,
          null,
          { canDeliverParcels }
        );
        return { success: true };
      }

      // 2. Direct fallback update
      const { error } = await supabase
        .from('riders')
        .update({
          can_deliver_parcels: canDeliverParcels,
          updated_at: new Date().toISOString()
        })
        .eq('id', riderId);

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(
            error,
            'Could not update parcel permission. Make sure the latest database migration has been applied.'
          )
        };
      }

      await this.logAdminAction(
        canDeliverParcels ? 'rider_parcel_approved' : 'rider_parcel_revoked',
        'rider',
        riderId,
        null,
        { canDeliverParcels }
      );

      return { success: true };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'Could not update parcel permission right now.')
      };
    }
  },

  /**
   * Fetch documents submitted by a rider for verification
   */
  async getRiderDocuments(riderId: string): Promise<RiderVerificationDocument[]> {
    if (!isSupabaseConfigured || !supabase || !riderId) return [];

    try {
      const { data, error } = await supabase
        .from('rider_verification_documents')
        .select('*')
        .eq('rider_id', riderId)
        .order('uploaded_at', { ascending: false });

      if (error || !data) return [];

      const documents: RiderVerificationDocument[] = [];
      for (const doc of data) {
        let signedUrl: string | null = null;
        if (doc.storage_path) {
          signedUrl = await this.getRiderDocumentSignedUrl(doc.storage_path);
        }

        documents.push({
          id: doc.id,
          riderId: doc.rider_id,
          documentType: doc.document_type,
          storagePath: doc.storage_path,
          fileName: doc.file_name,
          mimeType: doc.mime_type,
          fileSizeBytes: doc.file_size_bytes || 0,
          verificationStatus: doc.verification_status || 'pending',
          uploadedAt: doc.uploaded_at,
          verifiedAt: doc.verified_at,
          notes: doc.notes,
          documentUrl: signedUrl
        });
      }

      return documents;
    } catch {
      return [];
    }
  },

  /**
   * Generate temporary signed URL for sensitive rider document
   */
  async getRiderDocumentSignedUrl(storagePath: string): Promise<string | null> {
    if (!isSupabaseConfigured || !supabase || !storagePath) return null;
    try {
      const { data, error } = await supabase.storage
        .from('rider-documents')
        .createSignedUrl(storagePath, 3600);

      if (error || !data) return null;
      return data.signedUrl;
    } catch {
      return null;
    }
  },

  /**
   * Fetch customer records derived from orders and dedicated customers table
   */
  async getAllCustomers(): Promise<CustomerRecord[]> {
    if (!isSupabaseConfigured || !supabase) return [];

    try {
      const [ordersRes, customersRes] = await Promise.all([
        supabase
          .from('orders')
          .select('customer_phone, order_type, status, created_at')
          .order('created_at', { ascending: true }),
        supabase
          .from('customers')
          .select('*')
      ]);

      const orders = ordersRes.data || [];
      const dbCustomers = customersRes.data || [];

      const customerMap = new Map<
        string,
        CustomerRecord & { seededOrdersCount: number; matchedOrdersCount: number }
      >();

      const toCanonicalPhoneKey = (rawPhone?: string | null): { key: string; display: string } | null => {
        const trimmed = (rawPhone || '').trim();
        if (!trimmed) return null;
        const cleaned = trimmed.replace(/[^\d+]/g, '').replace(/^\+/, '');
        const digits =
          cleaned.startsWith('233') && cleaned.length === 12 ? '0' + cleaned.slice(3) : cleaned;
        if (/^0\d{9}$/.test(digits)) {
          return {
            key: digits,
            display: `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`
          };
        }
        return { key: trimmed.toLowerCase(), display: trimmed };
      };

      // 1. Seed from customers table if present (deduplicating any format variants of the same phone)
      dbCustomers.forEach((c) => {
        const resolved = toCanonicalPhoneKey(c.phone_number);
        if (!resolved) return;

        const existing = customerMap.get(resolved.key);
        const firstAt = c.first_order_at || c.created_at;
        const lastAt = c.last_order_at || c.created_at;

        if (existing) {
          existing.seededOrdersCount += c.total_orders || 1;
          existing.totalOrders = existing.seededOrdersCount;
          if (new Date(lastAt) > new Date(existing.lastOrderAt)) {
            existing.lastOrderAt = lastAt;
          }
          if (new Date(firstAt) < new Date(existing.firstOrderAt)) {
            existing.firstOrderAt = firstAt;
          }
        } else {
          const seededCount = c.total_orders || 1;
          customerMap.set(resolved.key, {
            customerPhone: resolved.display,
            totalOrders: seededCount,
            seededOrdersCount: seededCount,
            matchedOrdersCount: 0,
            completedOrders: 0,
            cancelledOrders: 0,
            textOrdersCount: 0,
            voiceOrdersCount: 0,
            firstOrderAt: firstAt,
            lastOrderAt: lastAt
          });
        }
      });

      // 2. Aggregate & enrich from real orders (merging all format variants into one unique contact)
      orders.forEach((row) => {
        const resolved = toCanonicalPhoneKey(row.customer_phone);
        if (!resolved) return;

        const isVoice = row.order_type === 'voice';
        const isCompleted = row.status === 'completed';
        const isCancelled = row.status === 'cancelled';

        const existing = customerMap.get(resolved.key);
        if (existing) {
          existing.matchedOrdersCount += 1;
          existing.totalOrders = Math.max(existing.matchedOrdersCount, existing.seededOrdersCount);
          if (isCompleted) existing.completedOrders += 1;
          if (isCancelled) existing.cancelledOrders += 1;
          if (isVoice) existing.voiceOrdersCount += 1;
          else existing.textOrdersCount += 1;
          if (new Date(row.created_at) > new Date(existing.lastOrderAt)) {
            existing.lastOrderAt = row.created_at;
          }
          if (new Date(row.created_at) < new Date(existing.firstOrderAt)) {
            existing.firstOrderAt = row.created_at;
          }
        } else {
          customerMap.set(resolved.key, {
            customerPhone: resolved.display,
            totalOrders: 1,
            seededOrdersCount: 0,
            matchedOrdersCount: 1,
            completedOrders: isCompleted ? 1 : 0,
            cancelledOrders: isCancelled ? 1 : 0,
            voiceOrdersCount: isVoice ? 1 : 0,
            textOrdersCount: isVoice ? 0 : 1,
            firstOrderAt: row.created_at,
            lastOrderAt: row.created_at
          });
        }
      });

      return Array.from(customerMap.values())
        .map((entry) => ({
          customerPhone: entry.customerPhone,
          totalOrders: entry.totalOrders,
          completedOrders: entry.completedOrders,
          cancelledOrders: entry.cancelledOrders,
          textOrdersCount: entry.textOrdersCount,
          voiceOrdersCount: entry.voiceOrdersCount,
          firstOrderAt: entry.firstOrderAt,
          lastOrderAt: entry.lastOrderAt
        }))
        .sort((a, b) => new Date(b.lastOrderAt).getTime() - new Date(a.lastOrderAt).getTime());
    } catch {
      return [];
    }
  },

  /**
   * Fetch all disputes with filtering
   */
  async getAllDisputes(filters?: {
    status?: 'all' | DisputeStatus;
    category?: 'all' | DisputeCategory;
    search?: string;
  }): Promise<Dispute[]> {
    if (!isSupabaseConfigured || !supabase) return [];

    try {
      let query = supabase.from('disputes').select('*').order('created_at', { ascending: false });

      if (filters?.status && filters.status !== 'all') {
        query = query.eq('status', filters.status);
      }

      if (filters?.category && filters.category !== 'all') {
        query = query.eq('category', filters.category);
      }

      if (filters?.search && filters.search.trim()) {
        const q = filters.search.trim();
        query = query.or(`dispute_reference.ilike.%${q}%,reporter_phone.ilike.%${q}%,description.ilike.%${q}%`);
      }

      const { data, error } = await query;
      if (error || !data) return [];

      return data.map((d) => ({
        id: d.id,
        disputeReference: d.dispute_reference,
        orderId: d.order_id,
        orderReference: d.order_reference,
        reporterType: d.reporter_type,
        reporterPhone: d.reporter_phone,
        category: d.category,
        description: d.description,
        status: d.status,
        resolutionNotes: d.resolution_notes,
        resolvedAt: d.resolved_at,
        resolvedBy: d.resolved_by,
        createdAt: d.created_at,
        updatedAt: d.updated_at
      }));
    } catch {
      return [];
    }
  },

  /**
   * Fetch single dispute with its full audit trail
   */
  async getDisputeDetails(disputeId: string): Promise<{ dispute: Dispute | null; updates: DisputeUpdate[] }> {
    if (!isSupabaseConfigured || !supabase || !disputeId) {
      return { dispute: null, updates: [] };
    }

    try {
      const [disputeRes, updatesRes] = await Promise.all([
        supabase.from('disputes').select('*').eq('id', disputeId).maybeSingle(),
        supabase.from('dispute_updates').select('*').eq('dispute_id', disputeId).order('created_at', { ascending: true })
      ]);

      if (disputeRes.error || !disputeRes.data) {
        return { dispute: null, updates: [] };
      }

      const d = disputeRes.data;
      const dispute: Dispute = {
        id: d.id,
        disputeReference: d.dispute_reference,
        orderId: d.order_id,
        orderReference: d.order_reference,
        reporterType: d.reporter_type,
        reporterPhone: d.reporter_phone,
        category: d.category,
        description: d.description,
        status: d.status,
        resolutionNotes: d.resolution_notes,
        resolvedAt: d.resolved_at,
        resolvedBy: d.resolved_by,
        createdAt: d.created_at,
        updatedAt: d.updated_at
      };

      const updates: DisputeUpdate[] = (updatesRes.data || []).map((u) => ({
        id: u.id,
        disputeId: u.dispute_id,
        authorId: u.author_id,
        authorEmail: u.author_email,
        updateType: u.update_type,
        oldStatus: u.old_status,
        newStatus: u.new_status,
        comment: u.comment,
        createdAt: u.created_at
      }));

      return { dispute, updates };
    } catch {
      return { dispute: null, updates: [] };
    }
  },

  /**
   * Log a new dispute
   */
  async createDispute(payload: {
    orderReference?: string;
    reporterType: 'customer' | 'rider' | 'admin';
    reporterPhone: string;
    category: DisputeCategory;
    description: string;
  }): Promise<{ success: boolean; disputeReference?: string; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Database connection unavailable.' };
    }

    try {
      const ref = `DSP-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

      // Resolve order ID if reference provided
      let orderId: string | null = null;
      if (payload.orderReference) {
        const { data: orderData } = await supabase
          .from('orders')
          .select('id')
          .eq('order_reference', payload.orderReference)
          .maybeSingle();
        if (orderData) orderId = orderData.id;
      }

      const { data, error } = await supabase
        .from('disputes')
        .insert({
          dispute_reference: ref,
          order_id: orderId,
          order_reference: payload.orderReference || null,
          reporter_type: payload.reporterType,
          reporter_phone: payload.reporterPhone,
          category: payload.category,
          description: payload.description,
          status: 'open'
        })
        .select('id, dispute_reference')
        .single();

      if (error || !data) {
        return { success: false, error: error?.message || 'Failed to create dispute.' };
      }

      await this.logAdminAction(
        'dispute_created',
        'dispute',
        data.id,
        payload.description.slice(0, 100),
        { disputeReference: data.dispute_reference, category: payload.category }
      );

      return { success: true, disputeReference: data.dispute_reference };
    } catch (err: unknown) {
      const error = err as Error;
      return { success: false, error: error.message };
    }
  },

  /**
   * Update dispute status and add note / resolution
   */
  async updateDisputeStatus(
    disputeId: string,
    newStatus: DisputeStatus,
    comment: string,
    resolutionNotes?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Database connection unavailable.' };
    }

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData?.session?.user;
      if (!user) {
        return { success: false, error: 'Administrator authentication required.' };
      }

      // Fetch current dispute status
      const { data: currentDispute } = await supabase
        .from('disputes')
        .select('status, dispute_reference')
        .eq('id', disputeId)
        .single();

      const oldStatus = currentDispute?.status || 'open';

      const updateData: Record<string, unknown> = {
        status: newStatus,
        updated_at: new Date().toISOString()
      };

      if (resolutionNotes) {
        updateData.resolution_notes = resolutionNotes;
      }

      if (newStatus === 'resolved' || newStatus === 'closed') {
        updateData.resolved_at = new Date().toISOString();
        updateData.resolved_by = user.id;
      }

      const { error: disputeErr } = await supabase
        .from('disputes')
        .update(updateData)
        .eq('id', disputeId);

      if (disputeErr) {
        return { success: false, error: disputeErr.message };
      }

      // Insert into dispute_updates
      await supabase.from('dispute_updates').insert({
        dispute_id: disputeId,
        author_id: user.id,
        author_email: user.email || 'admin@okadabook.com',
        update_type: newStatus === 'resolved' ? 'resolution' : 'status_change',
        old_status: oldStatus,
        new_status: newStatus,
        comment: comment.trim() || `Status updated from ${oldStatus} to ${newStatus}`
      });

      // Insert audit log
      await this.logAdminAction(
        `dispute_status_${newStatus}`,
        'dispute',
        disputeId,
        comment,
        { oldStatus, newStatus, disputeReference: currentDispute?.dispute_reference }
      );

      return { success: true };
    } catch (err: unknown) {
      const error = err as Error;
      return { success: false, error: error.message };
    }
  },

  /**
   * Fetch recent admin audit logs
   */
  async getAdminAuditLogs(limit = 30): Promise<AdminAuditLog[]> {
    if (!isSupabaseConfigured || !supabase) return [];

    try {
      const { data, error } = await supabase
        .from('admin_audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data) return [];

      return data.map((l) => ({
        id: l.id,
        adminUserId: l.admin_user_id,
        adminEmail: l.admin_email,
        action: l.action,
        targetType: l.target_type,
        targetId: l.target_id,
        reason: l.reason,
        metadata: l.metadata,
        createdAt: l.created_at
      }));
    } catch {
      return [];
    }
  },

  /**
   * Fetch system health & infrastructure metrics
   */
  async getSystemMetrics(): Promise<SystemMetricsData> {
    const defaultData: SystemMetricsData = {
      healthStatus: 'Healthy',
      healthReason: 'System is operating within expected parameters.',
      totalOrders: 0,
      successfulOrders: 0,
      failedOrders: 0,
      avgAcceptanceSeconds: null,
      onlineRiders: 0,
      audioUploadFailures: 0,
      imageUploadFailures: 0,
      databaseErrorsCount: 0,
      recentAuthFailures: 'Not yet configured — requires external monitoring',
      recentAdminActionsCount: 0,
      recentAuditLogs: [],
      evaluatedAt: new Date().toISOString()
    };

    if (!isSupabaseConfigured || !supabase) {
      return {
        ...defaultData,
        healthStatus: 'Needs attention',
        healthReason: 'Supabase credentials are not configured.'
      };
    }

    try {
      const [ordersRes, mediaRes, ridersRes, auditRes] = await Promise.all([
        supabase.from('orders').select('id, status, created_at, accepted_at'),
        supabase.from('order_media').select('id, media_type, upload_status'),
        supabase.from('riders').select('id, is_available'),
        supabase.from('admin_audit_logs').select('*').order('created_at', { ascending: false }).limit(10)
      ]);

      const orders = ordersRes.data || [];
      const media = mediaRes.data || [];
      const riders = ridersRes.data || [];
      const auditLogs = auditRes.data || [];

      const totalOrders = orders.length;
      const completedOrders = orders.filter((o) => o.status === 'completed').length;
      const cancelledOrders = orders.filter((o) => o.status === 'cancelled').length;

      const audioUploadFailures = media.filter(
        (m) => m.media_type === 'voice_recording' && m.upload_status === 'failed'
      ).length;

      const imageUploadFailures = media.filter(
        (m) => m.media_type !== 'voice_recording' && m.upload_status === 'failed'
      ).length;

      const onlineRiders = riders.filter((r) => r.is_available).length;

      // Acceptance time calculation
      let totalAcceptanceSec = 0;
      let acceptanceCount = 0;
      orders.forEach((o) => {
        if (o.accepted_at && o.created_at) {
          const diff = (new Date(o.accepted_at).getTime() - new Date(o.created_at).getTime()) / 1000;
          if (diff >= 0 && diff < 86400) {
            totalAcceptanceSec += diff;
            acceptanceCount++;
          }
        }
      });
      const avgAcceptanceSec = acceptanceCount > 0 ? Math.round(totalAcceptanceSec / acceptanceCount) : null;

      // Determine health status
      let healthStatus: 'Healthy' | 'Warning' | 'Needs attention' = 'Healthy';
      let healthReason = 'All database operations and fleet dispatch metrics are nominal.';

      const failureCount = audioUploadFailures + imageUploadFailures;
      if (failureCount > 5 || (totalOrders >= 10 && cancelledOrders / totalOrders > 0.4)) {
        healthStatus = 'Needs attention';
        healthReason = 'Elevated cancellation rate or media upload failures detected.';
      } else if (failureCount > 0 || (onlineRiders === 0 && orders.some((o) => o.status === 'pending'))) {
        healthStatus = 'Warning';
        healthReason = 'No riders online while pending customer orders exist.';
      }

      return {
        healthStatus,
        healthReason,
        totalOrders,
        successfulOrders: completedOrders,
        failedOrders: cancelledOrders,
        avgAcceptanceSeconds: avgAcceptanceSec,
        onlineRiders,
        audioUploadFailures,
        imageUploadFailures,
        databaseErrorsCount: ordersRes.error ? 1 : 0,
        recentAuthFailures: 'Not yet configured — requires external monitoring',
        recentAdminActionsCount: auditLogs.length,
        recentAuditLogs: auditLogs.map((l) => ({
          id: l.id,
          adminUserId: l.admin_user_id,
          adminEmail: l.admin_email,
          action: l.action,
          targetType: l.target_type,
          targetId: l.target_id,
          reason: l.reason,
          metadata: l.metadata,
          createdAt: l.created_at
        })),
        evaluatedAt: new Date().toISOString()
      };
    } catch {
      return defaultData;
    }
  },

  /**
   * Update an order status from admin console (e.g. Cancel or Complete)
   */
  async updateOrderStatus(orderId: string, status: OrderStatus): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Database connection unavailable.' };
    }

    try {
      const updateData: Record<string, unknown> = {
        status,
        updated_at: new Date().toISOString()
      };

      if (status === 'completed') {
        updateData.completed_at = new Date().toISOString();
      }

      const { error } = await supabase
        .from('orders')
        .update(updateData)
        .eq('id', orderId);

      if (error) {
        return { success: false, error: error.message };
      }

      await this.logAdminAction(
        `order_status_${status}`,
        'order',
        orderId,
        `Status set to ${status}`,
        { newStatus: status }
      );

      return { success: true };
    } catch (err: unknown) {
      const error = err as Error;
      return { success: false, error: error.message };
    }
  },

  /**
   * Toggle a rider's active online availability from admin console
   */
  async toggleRiderAvailability(riderId: string, isAvailable: boolean): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Database connection unavailable.' };
    }

    try {
      const { error } = await supabase
        .from('riders')
        .update({
          is_available: isAvailable,
          updated_at: new Date().toISOString()
        })
        .eq('id', riderId);

      if (error) {
        return { success: false, error: error.message };
      }

      await this.logAdminAction(
        isAvailable ? 'rider_set_online' : 'rider_set_offline',
        'rider',
        riderId,
        `Availability toggled to ${isAvailable ? 'online' : 'offline'}`
      );

      return { success: true };
    } catch (err: unknown) {
      const error = err as Error;
      return { success: false, error: error.message };
    }
  },

  /**
   * Generate signed audio URL for private recordings
   */
  async getVoiceAudioSignedUrl(storagePath: string): Promise<string | null> {
    if (!isSupabaseConfigured || !supabase || !storagePath) return null;
    try {
      const { data, error } = await supabase.storage
        .from('order-recordings')
        .createSignedUrl(storagePath, 3600);

      if (error || !data) return null;
      return data.signedUrl;
    } catch {
      return null;
    }
  },

  /**
   * Fetch pending rider "Forgot password?" requests
   */
  async getPasswordResetRequests(): Promise<
    Array<{
      id: string;
      riderId: string;
      riderName: string;
      riderPhone: string;
      createdAt: string;
    }>
  > {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const { data, error } = await supabase
        .from('rider_password_reset_requests')
        .select('id, rider_id, phone_number, created_at, riders(full_name, phone_number)')
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
      if (error || !data) return [];
      return data.map((row) => {
        const riderRel = (row as Record<string, unknown>).riders as
          | { full_name?: string; phone_number?: string }
          | Array<{ full_name?: string; phone_number?: string }>
          | null;
        const rider = Array.isArray(riderRel) ? riderRel[0] : riderRel;
        return {
          id: row.id as string,
          riderId: row.rider_id as string,
          riderName: rider?.full_name || 'Rider',
          riderPhone: rider?.phone_number || (row.phone_number as string),
          createdAt: row.created_at as string
        };
      });
    } catch {
      return [];
    }
  },

  /**
   * Admin sets a temporary password for a rider (after verifying identity by phone).
   * The rider is signed out everywhere and must choose a new password on next sign in.
   */
  async resetRiderPassword(
    riderId: string,
    temporaryPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Backend is not configured.' };
    }
    if (!temporaryPassword || temporaryPassword.length < 6) {
      return { success: false, error: 'Temporary password must be at least 6 characters.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_reset_rider_password', {
        p_rider_id: riderId,
        p_new_password: temporaryPassword
      });
      if (error) {
        return {
          success: false,
          error: error.message.includes('admin_reset_rider_password')
            ? 'Password reset is not set up yet. Run migration 20261203000002 in Supabase.'
            : error.message
        };
      }
      if (!data?.success) {
        return { success: false, error: data?.error || 'Could not reset password.' };
      }
      await this.logAdminAction('rider_password_reset', 'rider', riderId, 'Admin-assisted password reset');
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message || 'Could not reset password.' };
    }
  },

  /**
   * Dismiss a reset request (e.g. caller could not be verified)
   */
  async dismissPasswordResetRequest(requestId: string): Promise<{ success: boolean }> {
    if (!isSupabaseConfigured || !supabase) return { success: false };
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const { error } = await supabase
        .from('rider_password_reset_requests')
        .update({
          status: 'dismissed',
          resolved_at: new Date().toISOString(),
          resolved_by: sessionData?.session?.user?.id || null
        })
        .eq('id', requestId);
      return { success: !error };
    } catch {
      return { success: false };
    }
  },

  /**
   * Fetch pending rider refund requests for Admin 1-click review
   */
  async getPendingRefundRequests(): Promise<
    Array<{
      id: string;
      orderId: string;
      orderReference: string;
      riderId: string;
      riderName: string;
      riderPhone: string;
      reason: string;
      chargeType: 'wallet' | 'free_ride';
      amount: number;
      status: 'pending' | 'approved' | 'rejected';
      createdAt: string;
    }>
  > {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const { data, error } = await supabase
        .from('refund_requests')
        .select('*, riders(full_name, phone_number)')
        .eq('status', 'pending')
        .order('created_at', { ascending: false });

      if (error || !data) return [];

      return data.map((row: Record<string, unknown>) => {
        const riderObj = row.riders as { full_name?: string; phone_number?: string } | null;
        return {
          id: row.id as string,
          orderId: row.order_id as string,
          orderReference: row.order_reference as string,
          riderId: row.rider_id as string,
          riderName: riderObj?.full_name || 'Rider',
          riderPhone: riderObj?.phone_number || '',
          reason: row.reason as string,
          chargeType: (row.charge_type as 'wallet' | 'free_ride') || 'wallet',
          amount: Number(row.amount) || 0,
          status: (row.status as 'pending' | 'approved' | 'rejected') || 'pending',
          createdAt: row.created_at as string
        };
      });
    } catch {
      return [];
    }
  },

  /**
   * Approve or reject a rider refund request (1-click credit back to wallet)
   */
  async reviewRefundRequest(
    refundId: string,
    decision: 'approved' | 'rejected',
    notes?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Backend is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_review_refund_request', {
        p_refund_id: refundId,
        p_decision: decision,
        p_notes: notes || null
      });

      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.error || 'Review failed.' };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },

  /**
   * Fetch total GH₵ 3.00 commission revenue earned from riders
   */
  async getCommissionRevenueTotal(): Promise<number> {
    if (!isSupabaseConfigured || !supabase) return 0;
    try {
      const { data, error } = await supabase
        .from('wallet_transactions')
        .select('amount, type')
        .in('type', ['order_commission', 'refund']);

      if (error || !data) return 0;
      let net = 0;
      for (const tx of data as Array<{ amount: number; type: string }>) {
        if (tx.type === 'order_commission') net += Math.abs(Number(tx.amount) || 0);
        if (tx.type === 'refund') net -= Math.abs(Number(tx.amount) || 0);
      }
      return Math.max(0, Math.round(net * 100) / 100);
    } catch {
      return 0;
    }
  },

  /**
   * Fetch all manual MoMo top-up deposit requests (pending, approved, rejected) for notification records & metrics
   */
  async getAllManualTopups(limit = 50): Promise<ManualTopupRequestRecord[]> {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const { data, error } = await supabase
        .from('manual_topup_requests')
        .select('*, riders(full_name, phone_number)')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data) return [];

      return data.map((row: Record<string, unknown>) => {
        const riderObj = row.riders as { full_name?: string; phone_number?: string } | null;
        return {
          id: row.id as string,
          riderId: row.rider_id as string,
          riderName: riderObj?.full_name || 'Rider',
          riderPhone: riderObj?.phone_number || (row.sender_phone as string) || '',
          amount: Number(row.amount) || 0,
          claimedAmount: row.claimed_amount != null ? Number(row.claimed_amount) : Number(row.amount) || 0,
          momoNetwork: (row.momo_network as string) || 'MTN MoMo',
          senderPhone: (row.sender_phone as string) || '',
          transactionId: (row.transaction_id as string) || '',
          status: (row.status as 'pending' | 'approved' | 'rejected') || 'pending',
          reviewNotes: (row.review_notes as string) || null,
          reviewedAt: (row.reviewed_at as string) || null,
          createdAt: row.created_at as string
        };
      });
    } catch {
      return [];
    }
  },

  /**
   * Fetch pending manual MoMo top-up requests for 1-click Admin confirmation
   */
  async getPendingManualTopups(): Promise<ManualTopupRequestRecord[]> {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const { data, error } = await supabase
        .from('manual_topup_requests')
        .select('*, riders(full_name, phone_number)')
        .eq('status', 'pending')
        .order('created_at', { ascending: false });

      if (error || !data) return [];

      return data.map((row: Record<string, unknown>) => {
        const riderObj = row.riders as { full_name?: string; phone_number?: string } | null;
        return {
          id: row.id as string,
          riderId: row.rider_id as string,
          riderName: riderObj?.full_name || 'Rider',
          riderPhone: riderObj?.phone_number || '',
          amount: Number(row.amount) || 0,
          momoNetwork: (row.momo_network as string) || 'MTN MoMo',
          senderPhone: (row.sender_phone as string) || '',
          transactionId: (row.transaction_id as string) || '',
          status: (row.status as 'pending' | 'approved' | 'rejected') || 'pending',
          createdAt: row.created_at as string
        };
      });
    } catch {
      return [];
    }
  },

  /**
   * Approve or reject a manual MoMo top-up (1-click wallet credit with verified actual SMS amount override)
   */
  async reviewManualTopup(
    requestId: string,
    decision: 'approved' | 'rejected',
    notes?: string,
    verifiedAmount?: number
  ): Promise<{ success: boolean; creditedAmount?: number; newBalance?: number; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Backend is not configured.' };
    }
    try {
      const cleanVerified =
        verifiedAmount != null && Number.isFinite(verifiedAmount) && verifiedAmount > 0
          ? Math.round(verifiedAmount * 100) / 100
          : null;

      // If admin overrode the rider's claimed amount with the actual MoMo SMS amount,
      // also update the row first so even an older 3-arg RPC credits the exact verified amount!
      if (decision === 'approved' && cleanVerified != null) {
        await supabase
          .from('manual_topup_requests')
          .update({ amount: cleanVerified })
          .eq('id', requestId)
          .eq('status', 'pending');
      }

      // 1. Try 4-argument RPC with p_verified_amount
      let { data, error } = await supabase.rpc('admin_review_manual_topup', {
        p_request_id: requestId,
        p_decision: decision,
        p_notes: notes || null,
        p_verified_amount: cleanVerified
      });

      // 2. Fallback to 3-argument RPC if database function hasn't been upgraded to 4 arguments yet
      if (error && (error.message.includes('p_verified_amount') || error.message.includes('function'))) {
        const fallbackRes = await supabase.rpc('admin_review_manual_topup', {
          p_request_id: requestId,
          p_decision: decision,
          p_notes: notes || null
        });
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.error || 'Review failed.' };
      return {
        success: true,
        creditedAmount: data.credited_amount != null ? Number(data.credited_amount) : cleanVerified ?? undefined,
        newBalance: data.new_balance != null ? Number(data.new_balance) : undefined
      };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },

  /**
   * Get & update Manna MoMo payment receiver settings
   */
  async getPaymentSettings(): Promise<{
    momoNumber: string;
    momoName: string;
    momoNetwork: string;
  }> {
    const fallback = { momoNumber: '0245660622', momoName: 'Labour App Enterprise', momoNetwork: 'MTN MoMo' };
    if (!isSupabaseConfigured || !supabase) return fallback;
    try {
      const { data, error } = await supabase
        .from('platform_payment_settings')
        .select('momo_number, momo_name, momo_network')
        .eq('id', 1)
        .maybeSingle();
      if (error || !data) return fallback;
      return {
        momoNumber: data.momo_number || fallback.momoNumber,
        momoName: data.momo_name || fallback.momoName,
        momoNetwork: data.momo_network || fallback.momoNetwork
      };
    } catch {
      return fallback;
    }
  },

  async updatePaymentSettings(params: {
    momoNumber: string;
    momoName: string;
    momoNetwork: string;
  }): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Backend is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_update_payment_settings', {
        p_momo_number: params.momoNumber,
        p_momo_name: params.momoName,
        p_momo_network: params.momoNetwork
      });
      if (error) return { success: false, error: error.message };
      if (!data?.success) return { success: false, error: data?.error || 'Update failed.' };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: (err as Error).message };
    }
  },

  /**
   * Parse one or multiple pasted MoMo SMS messages into structured { transactionId, smsAmount, senderInfo, rawSms } records
   */
  parseMomoSmsText(rawText: string): Array<{
    transactionId: string;
    smsAmount: number;
    senderInfo: string;
    rawSms: string;
  }> {
    if (!rawText || !rawText.trim()) return [];

    // Split multiple pasted SMS messages by double newline or "Payment received" / "You have received" boundaries
    const chunks = rawText
      .split(/\n{2,}|(?=(?:Payment\s+received|You\s+have\s+received|Cash\s+In\s+received|Money\s+received))/i)
      .map((c) => c.trim())
      .filter(Boolean);

    const parsedList: Array<{
      transactionId: string;
      smsAmount: number;
      senderInfo: string;
      rawSms: string;
    }> = [];
    const seenTx = new Set<string>();

    for (const chunk of chunks) {
      // 1. Extract Transaction ID
      const txMatch =
        chunk.match(
          /(?:Transaction\s*ID|Trans\.?\s*ID|Financial\s*Transaction\s*Id|Tx\s*ID|Ref(?:erence)?)\s*[:#-]?\s*([A-Za-z0-9-]{5,35})/i
        ) || chunk.match(/\b([0-9]{8,20})\b/);

      const txId = txMatch && txMatch[1] ? txMatch[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase() : '';
      if (!txId || txId.length < 5 || seenTx.has(txId)) continue;

      // 2. Extract exact payment received amount (avoiding "Current Balance: GHS ..." or "Fee: GHS ...")
      const specificAmtMatch =
        chunk.match(/(?:received|for|sent|amount:?)\s*(?:of\s*)?(?:GHS|GH₵|GHC)\s*([0-9]+(?:\.[0-9]{1,2})?)/i) ||
        chunk.match(/(?:GHS|GH₵|GHC)\s*([0-9]+(?:\.[0-9]{1,2})?)/i);

      let smsAmount = specificAmtMatch && specificAmtMatch[1] ? Number(specificAmtMatch[1]) : 0;

      // Also support simple shorthand like "48291038472 15" or "48291038472, 15.00"
      if (!smsAmount) {
        const stripped = chunk.replace(txMatch ? txMatch[0] : '', ' ');
        const simpleNumMatch = stripped.match(/(?:GHS|GH₵|GHC)?\s*([0-9]+(?:\.[0-9]{1,2})?)/i);
        if (simpleNumMatch && simpleNumMatch[1]) {
          smsAmount = Number(simpleNumMatch[1]);
        }
      }

      if (!Number.isFinite(smsAmount) || smsAmount <= 0) continue;

      // 3. Extract sender name / phone if available
      const senderMatch = chunk.match(
        /from\s+([A-Za-z0-9\s.\-()+]{3,45}?)(?:\s+Current\s+Balance|\s+on\s+|\.\s+Transaction|\.\s+Financial|$)/i
      );
      const senderInfo = senderMatch && senderMatch[1] ? senderMatch[1].trim() : 'MoMo SMS Receipt';

      seenTx.add(txId);
      parsedList.push({
        transactionId: txId,
        smsAmount: Math.round(smsAmount * 100) / 100,
        senderInfo,
        rawSms: chunk
      });
    }

    return parsedList;
  },

  /**
   * Forward / Save one or multiple Admin MoMo SMS receipts into the system for automatic Transaction ID & Amount comparison
   */
  async forwardMomoSmsToSystem(rawText: string): Promise<{
    success: boolean;
    savedCount: number;
    parsedReceipts: AdminForwardedMomoReceipt[];
    error?: string;
  }> {
    const parsed = this.parseMomoSmsText(rawText);
    if (parsed.length === 0) {
      return {
        success: false,
        savedCount: 0,
        parsedReceipts: [],
        error:
          'Could not detect a Transaction ID and GHS amount. Paste the full MoMo SMS (e.g. "Payment received for GHS 15.00... Transaction ID: 48291038472") or enter "TXID AMOUNT".'
      };
    }

    const nowIso = new Date().toISOString();
    const results: AdminForwardedMomoReceipt[] = [];

    // 1. Persist in localStorage immediately so comparison works even offline or before SQL migration
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const existingRaw = window.localStorage.getItem('manna_admin_forwarded_momo_sms');
        const existing: AdminForwardedMomoReceipt[] = existingRaw ? JSON.parse(existingRaw) : [];
        const map = new Map<string, AdminForwardedMomoReceipt>();
        for (const item of existing) {
          map.set(item.transactionId, item);
        }
        for (const p of parsed) {
          const rec: AdminForwardedMomoReceipt = {
            id: `local-sms-${p.transactionId}`,
            transactionId: p.transactionId,
            smsAmount: p.smsAmount,
            senderInfo: p.senderInfo,
            rawSms: p.rawSms,
            createdAt: nowIso
          };
          map.set(p.transactionId, rec);
          results.push(rec);
        }
        window.localStorage.setItem(
          'manna_admin_forwarded_momo_sms',
          JSON.stringify(Array.from(map.values()).slice(0, 200))
        );
      }
    } catch {
      // ignore storage errors
    }

    // 2. Save to Supabase public.admin_momo_sms_receipts via RPC or direct upsert
    if (isSupabaseConfigured && supabase) {
      for (const p of parsed) {
        try {
          const { error: rpcErr } = await supabase.rpc('ingest_forwarded_momo_sms', {
            p_raw_sms: p.rawSms,
            p_transaction_id: p.transactionId,
            p_sms_amount: p.smsAmount,
            p_sender_info: p.senderInfo
          });

          if (rpcErr) {
            await supabase.from('admin_momo_sms_receipts').upsert(
              {
                transaction_id: p.transactionId,
                sms_amount: p.smsAmount,
                sender_info: p.senderInfo,
                raw_sms: p.rawSms
              },
              { onConflict: 'transaction_id' }
            );
          }
        } catch {
          // Fallback to localStorage copy already saved above
        }
      }
    }

    return {
      success: true,
      savedCount: parsed.length,
      parsedReceipts: results
    };
  },

  /**
   * Fetch all forwarded Admin MoMo SMS receipts for Transaction ID & Amount comparison
   */
  async getForwardedMomoReceipts(): Promise<AdminForwardedMomoReceipt[]> {
    const map = new Map<string, AdminForwardedMomoReceipt>();

    // 1. Load localStorage cache
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = window.localStorage.getItem('manna_admin_forwarded_momo_sms');
        if (raw) {
          const list = JSON.parse(raw) as AdminForwardedMomoReceipt[];
          if (Array.isArray(list)) {
            for (const item of list) {
              if (item.transactionId) {
                map.set(item.transactionId.toUpperCase(), item);
              }
            }
          }
        }
      }
    } catch {
      // ignore
    }

    // 2. Load from Supabase public.admin_momo_sms_receipts
    if (isSupabaseConfigured && supabase) {
      try {
        const { data, error } = await supabase
          .from('admin_momo_sms_receipts')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100);

        if (!error && Array.isArray(data)) {
          for (const row of data as Array<Record<string, unknown>>) {
            const txId = ((row.transaction_id as string) || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
            if (!txId) continue;
            map.set(txId, {
              id: row.id as string,
              transactionId: txId,
              smsAmount: Number(row.sms_amount) || 0,
              senderInfo: (row.sender_info as string) || null,
              rawSms: (row.raw_sms as string) || '',
              createdAt: row.created_at as string
            });
          }
        }
      } catch {
        // table may not be migrated yet
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  },

  /**
   * Fetch all customer ride ratings and review comments (1–5 stars + review_note)
   */
  async getAllOrderRatings(riderId?: string): Promise<OrderRatingRecord[]> {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      // 1. Try RPC function if no specific rider filter
      if (!riderId) {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('admin_get_all_ratings');
        if (!rpcErr && Array.isArray(rpcData)) {
          return rpcData.map((row: Record<string, unknown>) => ({
            id: row.id as string,
            orderId: row.order_id as string,
            orderReference: (row.order_reference as string) || '',
            riderId: (row.rider_id as string) || null,
            riderName: (row.rider_name as string) || 'Rider',
            riderPhone: (row.rider_phone as string) || '',
            customerPhone: (row.customer_phone as string) || '',
            rating: Number(row.rating) || 5,
            reviewNote: (row.review_note as string) || null,
            createdAt: row.created_at as string
          }));
        }
      }

      // 2. Direct query fallback on order_ratings joined with riders
      let query = supabase
        .from('order_ratings')
        .select('*, riders(full_name, phone_number)')
        .order('created_at', { ascending: false })
        .limit(150);

      if (riderId) {
        query = query.eq('rider_id', riderId);
      }

      const { data, error } = await query;
      if (error || !data) return [];

      return data.map((row: Record<string, unknown>) => {
        const riderObj = row.riders as { full_name?: string; phone_number?: string } | null;
        return {
          id: row.id as string,
          orderId: row.order_id as string,
          orderReference: (row.order_reference as string) || '',
          riderId: (row.rider_id as string) || null,
          riderName: riderObj?.full_name || 'Rider',
          riderPhone: riderObj?.phone_number || '',
          customerPhone: (row.customer_phone as string) || '',
          rating: Number(row.rating) || 5,
          reviewNote: (row.review_note as string) || null,
          createdAt: row.created_at as string
        };
      });
    } catch {
      return [];
    }
  },

  /**
   * Fetch customer ride & app experience feedback submitted from the popup card
   */
  async getAllCustomerExperienceFeedback(): Promise<CustomerExperienceFeedback[]> {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const { data, error } = await supabase
        .from('customer_experience_feedback')
        .select('id, order_reference, customer_phone, ride_rating, app_rating, comment, created_at')
        .order('created_at', { ascending: false })
        .limit(100);

      if (error || !Array.isArray(data)) return [];

      return data.map((row: Record<string, unknown>) => ({
        id: row.id as string,
        orderReference: (row.order_reference as string) || null,
        customerPhone: (row.customer_phone as string) || null,
        rideRating: row.ride_rating != null ? Number(row.ride_rating) : null,
        appRating: row.app_rating != null ? Number(row.app_rating) : null,
        comment: (row.comment as string) || null,
        createdAt: row.created_at as string
      }));
    } catch {
      return [];
    }
  }
};
