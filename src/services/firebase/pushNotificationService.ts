import { supabase } from '../supabase';
import { isAdminContext } from '../../utils/adminHost';
import {
  getFcmToken,
  getNotificationPermissionState,
  requestNotificationPermission,
  onForegroundMessage,
  playNotificationChime,
  displayNativeNotification
} from './firebaseMessaging';
import type {
  PushNotificationPayload,
  PushNotificationDispatchResult,
  PushNotificationRecord,
  NotificationRecipientType
} from '../../types';

type NotificationListener = (notification: PushNotificationPayload) => void;

class PushNotificationService {
  private listeners: Set<NotificationListener> = new Set();
  private isRealtimeSubscribed: boolean = false;
  private currentRegisteredToken: string | null = null;
  private unsubscribeForeground: (() => void) | null = null;
  private recentTopupTxIds: Set<string> = new Set();

  constructor() {
    // Listen for FCM foreground messages
    if (typeof window !== 'undefined') {
      this.unsubscribeForeground = onForegroundMessage((payload) => {
        this.emitToListeners(payload);
      });
    }
  }

  public destroy(): void {
    if (this.unsubscribeForeground) {
      this.unsubscribeForeground();
      this.unsubscribeForeground = null;
    }
  }

  /**
   * Subscribe an in-app listener to receive incoming push notifications
   */
  public subscribe(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitToListeners(notification: PushNotificationPayload): void {
    this.listeners.forEach((cb) => {
      try {
        cb(notification);
      } catch (err) {
        console.error('[PushNotificationService] Listener error:', err);
      }
    });
  }

  /**
   * Get current device notification permission
   */
  public getPermissionStatus() {
    return getNotificationPermissionState();
  }

  /**
   * Request push permission and register token to Supabase for a Customer
   */
  public async registerCustomerNotifications(params: {
    phoneNumber?: string;
    orderReference?: string;
  }): Promise<{ success: boolean; token?: string; error?: string }> {
    try {
      const permission = await requestNotificationPermission();
      if (permission !== 'granted') {
        return { success: false, error: 'Notification permission denied' };
      }

      const token = await getFcmToken();
      if (!token) {
        return { success: false, error: 'Could not obtain FCM token' };
      }

      this.currentRegisteredToken = token;

      if (supabase) {
        const deviceInfo = typeof navigator !== 'undefined' ? {
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          language: navigator.language,
          registeredAt: new Date().toISOString()
        } : {};

        await supabase.rpc('register_fcm_token', {
          p_token: token,
          p_user_type: 'customer',
          p_phone_number: params.phoneNumber || null,
          p_order_reference: params.orderReference || null,
          p_device_info: deviceInfo
        });
      }

      // Store in localStorage for reference
      if (typeof window !== 'undefined') {
        localStorage.setItem('okada_fcm_registered_type', 'customer');
        if (params.orderReference) {
          localStorage.setItem(`okada_fcm_token_${params.orderReference}`, token);
        }
      }

      return { success: true, token };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  /**
   * Request push permission and register token for a Rider
   */
  public async registerRiderNotifications(riderId: string): Promise<{ success: boolean; token?: string; error?: string }> {
    try {
      const permission = await requestNotificationPermission();
      if (permission !== 'granted') {
        return { success: false, error: 'Notification permission denied' };
      }

      const token = await getFcmToken();
      if (!token) {
        return { success: false, error: 'Could not obtain FCM token' };
      }

      this.currentRegisteredToken = token;

      if (supabase) {
        const deviceInfo = typeof navigator !== 'undefined' ? {
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          language: navigator.language,
          riderId,
          registeredAt: new Date().toISOString()
        } : {};

        await supabase.rpc('register_fcm_token', {
          p_token: token,
          p_user_type: 'rider',
          p_device_info: deviceInfo
        });
      }

      if (typeof window !== 'undefined') {
        localStorage.setItem('okada_fcm_registered_type', 'rider');
      }

      return { success: true, token };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  /**
   * Request push permission and register token for an Admin
   */
  public async registerAdminNotifications(): Promise<{ success: boolean; token?: string; error?: string }> {
    try {
      const permission = await requestNotificationPermission();
      if (permission !== 'granted') {
        return { success: false, error: 'Notification permission denied' };
      }

      const token = await getFcmToken();
      if (!token) {
        return { success: false, error: 'Could not obtain FCM token' };
      }

      this.currentRegisteredToken = token;

      if (supabase) {
        const deviceInfo = typeof navigator !== 'undefined' ? {
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          language: navigator.language,
          role: 'admin',
          registeredAt: new Date().toISOString()
        } : {};

        await supabase.rpc('register_fcm_token', {
          p_token: token,
          p_user_type: 'admin',
          p_device_info: deviceInfo
        });
      }

      if (typeof window !== 'undefined') {
        localStorage.setItem('okada_fcm_registered_type', 'admin');
      }

      return { success: true, token };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  /**
   * Unregister FCM token on logout or user toggle
   */
  public async unregisterToken(): Promise<boolean> {
    try {
      const token = this.currentRegisteredToken || (typeof localStorage !== 'undefined' ? localStorage.getItem('okada_dev_fcm_token') : null);
      if (token && supabase) {
        await supabase.rpc('delete_fcm_token', { p_token: token });
      }
      this.currentRegisteredToken = null;
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('okada_fcm_registered_type');
      }
      return true;
    } catch (err) {
      console.warn('[PushNotificationService] Unregister error:', err);
      return false;
    }
  }

  /**
   * Checks whether an order-specific customer notification belongs to this browser/device
   * by matching localStorage recent orders, registered order FCM token, or active tracking URL.
   */
  private isCustomerOrderOwnedByDevice(orderReference: string): boolean {
    if (typeof window === 'undefined') return false;
    const normalizedRef = orderReference.trim().toUpperCase();
    if (!normalizedRef) return false;

    try {
      // 1. Check active URL tracking parameter (?ref=OKD-XXXXXX)
      const urlParams = new URLSearchParams(window.location.search);
      const urlRef = (urlParams.get('ref') || '').trim().toUpperCase();
      if (urlRef && urlRef === normalizedRef) {
        return true;
      }

      if (!window.localStorage) return false;

      // 2. Check if this device explicitly registered an FCM token for this order
      if (window.localStorage.getItem(`okada_fcm_token_${normalizedRef}`)) {
        return true;
      }

      // 3. Check if this order exists in the customer's local recent orders history
      const recentRaw = window.localStorage.getItem('okada_recent_orders');
      if (recentRaw) {
        const recentOrders = JSON.parse(recentRaw) as Array<{ orderReference?: string }>;
        if (Array.isArray(recentOrders)) {
          const hasMatch = recentOrders.some(
            (o) => (o.orderReference || '').trim().toUpperCase() === normalizedRef
          );
          if (hasMatch) return true;
        }
      }
    } catch {
      return false;
    }

    return false;
  }

  /**
   * Setup Realtime listener for incoming in-app notifications
   */
  public initRealtimeSubscription(filter?: {
    recipientType?: NotificationRecipientType;
    orderReference?: string;
  }): () => void {
    if (!supabase || this.isRealtimeSubscribed) {
      return () => {};
    }

    const channelName = `push-notifications-${filter?.recipientType || 'all'}-${Date.now()}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'push_notifications' },
        async (payload) => {
          const raw = payload.new as Record<string, unknown>;
          const recordRecipientType = (raw.recipient_type ?? raw.recipientType) as NotificationRecipientType | undefined;
          const recordRecipientId = (raw.recipient_id ?? raw.recipientId ?? null) as string | null;
          const recordOrderRef = (raw.order_reference ?? raw.orderReference ?? null) as string | null;
          const recordTitle = (raw.title as string) || '';
          const recordBody = (raw.body as string) || '';
          const recordData = (raw.data as Record<string, string>) || {};

          // 1. Check if notification matches explicit filter scope
          if (filter?.orderReference && recordOrderRef && recordOrderRef !== filter.orderReference) {
            return;
          }
          if (filter?.recipientType && recordRecipientType && recordRecipientType !== 'all' && recordRecipientType !== filter.recipientType) {
            return;
          }

          // 2. Strict user-targeted delivery: if recipient_id is set (e.g. specific rider approval/decline),
          // ONLY deliver to the authenticated user whose auth.users.id matches recipient_id
          if (recordRecipientId) {
            try {
              const { data: sessionData } = await supabase.auth.getSession();
              const currentUserId = sessionData?.session?.user?.id || null;
              if (!currentUserId || currentUserId !== recordRecipientId) {
                return;
              }
            } catch {
              return;
            }
          } else if (typeof window !== 'undefined' && recordRecipientType && recordRecipientType !== 'all') {
            // 3. Portal-level scoping for non-targeted broadcasts
            const path = window.location.pathname || '/';
            const onAdminPortal = isAdminContext(path);
            if (recordRecipientType === 'admin' && !onAdminPortal) {
              return;
            }
            if (recordRecipientType === 'rider' && !path.startsWith('/rider')) {
              return;
            }
            if (recordRecipientType === 'customer') {
              if (onAdminPortal || path.startsWith('/rider')) {
                return;
              }
              // Order-specific customer notifications (e.g. rider accepted / completed ride)
              // must ONLY notify the customer device that placed or is tracking that order
              if (recordOrderRef && !this.isCustomerOrderOwnedByDevice(recordOrderRef)) {
                return;
              }
            }
          }

          const notification: PushNotificationPayload = {
            title: recordTitle,
            body: recordBody,
            orderReference: recordOrderRef || undefined,
            data: recordData,
            clickAction: recordData?.click_action || (recordData?.type === 'manual_topup_request' ? '/portal/riders' : '/')
          };

          // Deduplicate rapid duplicate manual_topup_request notifications for the same transactionId
          const txId = (recordData?.transactionId || '').trim().toUpperCase();
          if (txId && recordRecipientType === 'admin') {
            if (this.recentTopupTxIds.has(txId)) {
              return;
            }
            this.recentTopupTxIds.add(txId);
            setTimeout(() => this.recentTopupTxIds.delete(txId), 15000);
          }

          // Play audio alert
          playNotificationChime(recordRecipientType === 'rider' ? 'order' : 'ride');

          // If document is backgrounded, show native alert
          if (typeof document !== 'undefined' && document.hidden) {
            displayNativeNotification(notification);
          }

          // Emit to all component listeners
          this.emitToListeners(notification);
        }
      )
      .subscribe();

    this.isRealtimeSubscribed = true;

    return () => {
      supabase.removeChannel(channel);
      this.isRealtimeSubscribed = false;
    };
  }

  /**
   * Core dispatcher: sends push notification via Supabase Edge Function or database RPC
   */
  public async dispatchNotification(params: {
    recipientType: NotificationRecipientType;
    title: string;
    body: string;
    tokens?: string[];
    orderReference?: string;
    bookingToken?: string;
    recipientPhone?: string;
    recipientId?: string;
    pickupStation?: string;
    dispatchWave?: 1 | 2 | 3;
    clickAction?: string;
    data?: Record<string, string>;
    skipEdgeFunction?: boolean;
    useAnonymousAuth?: boolean;
  }): Promise<PushNotificationDispatchResult> {
    if (!supabase) {
      return { success: false, error: 'Database client not initialized' };
    }

    try {
      // 1. Attempt via Supabase Edge Function (unless skipped for non-privileged Realtime broadcasts)
      if (!params.skipEdgeFunction) {
        const invokeOptions: {
          body: Record<string, unknown>;
          headers?: Record<string, string>;
        } = {
          body: {
            tokens: params.tokens,
            recipient_type: params.recipientType,
            recipient_id: params.recipientId,
            recipient_phone: params.recipientPhone,
            order_reference: params.orderReference,
            booking_token: params.bookingToken,
            pickup_station: params.pickupStation,
            dispatch_wave: params.dispatchWave,
            title: params.title,
            body: params.body,
            click_action: params.clickAction,
            data: {
              ...params.data,
              orderReference: params.orderReference || '',
              bookingToken: params.bookingToken || '',
              click_action: params.clickAction || '/'
            }
          }
        };

        // For anonymous customer bookings with a capability token, omit any active Rider/Admin
        // browser session JWT so same-browser role switching doesn't trigger a 403 Forbidden.
        if (params.useAnonymousAuth) {
          invokeOptions.headers = { Authorization: '' };
        }

        const { data: edgeResult, error: edgeError } = await supabase.functions.invoke('send-push-notification', invokeOptions);

        if (!edgeError && edgeResult?.success) {
          return edgeResult;
        }
      }

      // 2. Direct Database Fallback: record notification directly in Supabase
      // This immediately broadcasts to all active portals via Supabase Realtime!
      await supabase.rpc('record_push_notification', {
        p_recipient_type: params.recipientType,
        p_title: params.title,
        p_body: params.body,
        p_order_reference: params.orderReference || null,
        p_recipient_id: params.recipientId || null,
        p_recipient_phone: params.recipientPhone || null,
        p_data: {
          ...params.data,
          orderReference: params.orderReference || null,
          click_action: params.clickAction || '/'
        }
      });

      return {
        success: true,
        sentCount: 0,
        deliveredByFirebase: false,
        isSimulated: true,
        message: 'Notification recorded and broadcast via Realtime'
      };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  // ============================================================================
  // Specialized Lifecycle Notification Triggers
  // ============================================================================

  /**
   * Trigger when a new order is created
   * Alerts:
   * 1. All available Riders: "🛵 New Ride Request: OKD-XXXXXX"
   * 2. All Admins: "📋 New Order Placed: OKD-XXXXXX"
   */
  public async notifyOrderCreated(order: {
    orderReference: string;
    bookingToken?: string;
    orderId?: string;
    orderType: string;
    serviceType?: 'ride' | 'delivery';
    customerPhone: string;
    orderDescription?: string | null;
    pickupStation?: string | null;
    dispatchWave?: 1 | 2 | 3;
  }): Promise<void> {
    const isParcel = order.serviceType === 'delivery';
    const rawDesc =
      order.orderType === 'voice'
        ? isParcel
          ? 'Voice parcel delivery request — tap to listen'
          : 'Voice ride request — tap to listen'
        : (order.orderDescription || (isParcel ? 'New parcel delivery request' : 'New ride request')).replace(/^\[(Ride|Parcel Delivery)\]\s*/i, '');
    const brief = rawDesc.length > 60 ? `${rawDesc.substring(0, 57)}...` : rawDesc;
    const baseLabel = isParcel ? 'New Parcel' : 'New Ride';
    const title = order.pickupStation
      ? `${baseLabel} • ${order.pickupStation}`
      : isParcel
      ? 'New Parcel Delivery'
      : 'New Ride Request';

    // 1. Notify Riders via Edge Function with verified capability token & station wave
    await this.dispatchNotification({
      recipientType: 'rider',
      title,
      body: brief,
      orderReference: order.orderReference,
      bookingToken: order.bookingToken || order.orderId,
      recipientPhone: order.customerPhone,
      pickupStation: order.pickupStation || undefined,
      dispatchWave: order.dispatchWave || 1,
      clickAction: '/rider',
      useAnonymousAuth: true,
      data: {
        type: 'new_order_broadcast',
        orderReference: order.orderReference,
        orderType: order.orderType,
        serviceType: isParcel ? 'delivery' : 'ride',
        pickupStation: order.pickupStation || '',
        dispatchWave: String(order.dispatchWave || 1),
        customerPhone: order.customerPhone,
        bookingToken: order.bookingToken || order.orderId || ''
      }
    });

    // 2. Record Admin notification directly in Supabase audit history on initial order creation (Wave 1)
    // (Broadcasts to Admin portal via Supabase Realtime without unauthorized Edge Function broadcast)
    if (supabase && (!order.dispatchWave || order.dispatchWave === 1)) {
      try {
        const stationSuffix = order.pickupStation ? ` • ${order.pickupStation}` : '';
        await supabase.rpc('record_push_notification', {
          p_recipient_type: 'admin',
          p_title: `📋 New Order: ${order.orderReference}`,
          p_body: `Customer: ${order.customerPhone} • ${order.orderType === 'voice' ? 'Voice' : 'Text'}${stationSuffix}`,
          p_order_reference: order.orderReference,
          p_recipient_id: null,
          p_recipient_phone: order.customerPhone,
          p_data: {
            type: 'new_order_admin',
            orderReference: order.orderReference,
            customerPhone: order.customerPhone,
            click_action: '/portal/trips',
            sent_at: new Date().toISOString()
          }
        });
      } catch {
        // Silent catch for background admin broadcast record
      }
    }
  }

  /**
   * Trigger when a rider accepts an order
   * Alerts:
   * 1. Customer: "🎉 Rider Assigned! [Rider Name] is on the way."
   * 2. Admins: "🤝 Order OKD-XXXXXX accepted by [Rider Name]"
   */
  public async notifyOrderAccepted(order: {
    orderReference: string;
    customerPhone: string;
  }, rider: {
    fullName: string;
    phoneNumber: string;
    motorcycleModel?: string;
    motorcycleRegistration?: string;
    verificationStatus?: string;
  }): Promise<void> {
    const plateInfo = rider.motorcycleRegistration ? ` (${rider.motorcycleRegistration})` : '';
    const isRiderApproved = rider.verificationStatus === undefined || rider.verificationStatus === 'approved';

    // Notify Customer
    await this.dispatchNotification({
      recipientType: 'customer',
      title: 'Rider on the way',
      body: `${rider.fullName}${plateInfo} accepted your ride.`,
      orderReference: order.orderReference,
      recipientPhone: order.customerPhone,
      clickAction: `/?ref=${order.orderReference}&tab=track`,
      skipEdgeFunction: !isRiderApproved,
      data: {
        type: 'order_accepted',
        orderReference: order.orderReference,
        riderName: rider.fullName,
        riderPhone: rider.phoneNumber
      }
    });

    // Record Admin notification directly in Supabase audit history (broadcasts via Realtime without triggering 403)
    await this.dispatchNotification({
      recipientType: 'admin',
      title: `🤝 Order Accepted: ${order.orderReference}`,
      body: `Rider ${rider.fullName} (${rider.phoneNumber}) accepted • Customer: ${order.customerPhone}`,
      orderReference: order.orderReference,
      recipientPhone: order.customerPhone,
      clickAction: '/portal/trips',
      skipEdgeFunction: true,
      data: {
        type: 'order_accepted_admin',
        orderReference: order.orderReference,
        riderName: rider.fullName,
        riderPhone: rider.phoneNumber,
        click_action: '/portal/trips'
      }
    });
  }

  /**
   * Trigger when an order is completed / delivered
   * Alerts:
   * 1. Customer: "Ride Completed — Thank you for riding with Meyourm."
   * 2. Admins: "✅ Order Delivered: OKD-XXXXXX"
   */
  public async notifyOrderCompleted(order: {
    orderReference: string;
    customerPhone: string;
    riderVerificationStatus?: string;
    riderName?: string;
    riderPhone?: string;
  }): Promise<void> {
    const isRiderApproved = order.riderVerificationStatus === undefined || order.riderVerificationStatus === 'approved';

    await this.dispatchNotification({
      recipientType: 'customer',
      title: 'Ride Completed',
      body: 'Thank you for riding with Meyourm.',
      orderReference: order.orderReference,
      recipientPhone: order.customerPhone,
      clickAction: `/?ref=${order.orderReference}&tab=track`,
      skipEdgeFunction: !isRiderApproved,
      data: {
        type: 'order_completed',
        orderReference: order.orderReference
      }
    });

    // Alert Admin Portal in real time when the order is delivered / completed
    const riderSummary = order.riderName
      ? `${order.riderName}${order.riderPhone ? ` (${order.riderPhone})` : ''}`
      : 'Assigned rider';

    await this.dispatchNotification({
      recipientType: 'admin',
      title: `✅ Order Delivered: ${order.orderReference}`,
      body: `Completed by ${riderSummary} • Customer: ${order.customerPhone}`,
      orderReference: order.orderReference,
      recipientPhone: order.customerPhone,
      clickAction: '/portal/trips',
      skipEdgeFunction: true,
      data: {
        type: 'order_completed_admin',
        orderReference: order.orderReference,
        riderName: order.riderName || '',
        riderPhone: order.riderPhone || '',
        click_action: '/portal/trips'
      }
    });
  }

  /**
   * Trigger when a new rider registers
   * Alerts:
   * 1. Admins: "👤 New Rider Registration: [Rider Name] awaiting approval"
   */
  public async notifyRiderRegistered(rider: {
    fullName: string;
    phoneNumber: string;
    operatingArea: string;
  }): Promise<void> {
    await this.dispatchNotification({
      recipientType: 'admin',
      title: `👤 New Rider Registered: ${rider.fullName}`,
      body: `Phone: ${rider.phoneNumber} • Area: ${rider.operatingArea}. Review verification in Admin Portal.`,
      clickAction: '/portal/riders',
      skipEdgeFunction: true,
      data: {
        type: 'rider_registered',
        riderName: rider.fullName,
        riderPhone: rider.phoneNumber
      }
    });
  }

  /**
   * Trigger when a rider sends a MoMo Payment / Transaction ID for wallet deposit
   * Creates a notification record for Admin Portal and a confirmation record for the Rider
   */
  public async notifyManualTopupSubmitted(params: {
    requestId?: string;
    riderId?: string;
    riderUserId?: string;
    riderName: string;
    riderPhone: string;
    amount: number;
    momoNetwork: string;
    transactionId: string;
    skipAdminRecord?: boolean;
  }): Promise<void> {
    const cleanTx = params.transactionId.trim().toUpperCase();
    const formattedAmount = Number(params.amount || 0).toFixed(2);

    if (!params.skipAdminRecord) {
      await this.dispatchNotification({
        recipientType: 'admin',
        title: `💰 Deposit Payment ID: GH₵ ${formattedAmount}`,
        body: `${params.riderName} (${params.riderPhone}) sent Payment ID ${cleanTx} via ${params.momoNetwork}`,
        recipientPhone: params.riderPhone,
        clickAction: '/portal/riders',
        skipEdgeFunction: true,
        data: {
          type: 'manual_topup_request',
          requestId: params.requestId || '',
          riderId: params.riderId || '',
          riderName: params.riderName,
          riderPhone: params.riderPhone,
          amount: formattedAmount,
          momoNetwork: params.momoNetwork,
          transactionId: cleanTx,
          click_action: '/portal/riders'
        }
      });
    }

    if (params.riderUserId) {
      await this.dispatchNotification({
        recipientType: 'rider',
        recipientId: params.riderUserId,
        title: `💰 Payment ID Recorded: GH₵ ${formattedAmount}`,
        body: `Payment ID ${cleanTx} (${params.momoNetwork}) sent for deposit verification.`,
        recipientPhone: params.riderPhone,
        clickAction: '/rider',
        skipEdgeFunction: true,
        data: {
          type: 'manual_topup_submitted_rider',
          requestId: params.requestId || '',
          amount: formattedAmount,
          momoNetwork: params.momoNetwork,
          transactionId: cleanTx,
          click_action: '/rider'
        }
      });
    }
  }

  /**
   * Trigger when admin updates rider status
   * Alerts:
   * 1. Rider: "🛡️ Rider Account Status: [Approved / Suspended]"
   */
  public async notifyRiderStatusChanged(params: {
    riderId: string;
    riderUserId: string;
    riderName: string;
    status: string;
    reason?: string;
  }): Promise<void> {
    if (!params.riderUserId) {
      return;
    }

    const isApproved = params.status === 'approved';
    const title = isApproved ? '🎉 Congratulations! You are Verified' : `🛡️ Account Notice: Status is ${params.status}`;
    const body = isApproved
      ? 'Your rider documents have been approved by admin. You can now accept rides anytime!'
      : (params.reason || `Your account verification status has been updated to ${params.status}.`);

    await this.dispatchNotification({
      recipientType: 'rider',
      recipientId: params.riderUserId,
      title,
      body,
      clickAction: '/rider',
      data: {
        type: 'rider_status_update',
        status: params.status,
        riderId: params.riderId,
        riderUserId: params.riderUserId
      }
    });
  }

  /**
   * Fetch recent notification history from database
   */
  public async getNotificationHistory(params: {
    recipientType?: NotificationRecipientType;
    orderReference?: string;
    limit?: number;
  }): Promise<PushNotificationRecord[]> {
    if (!supabase) return [];

    try {
      const maxItems = params.limit || 20;
      let query = supabase
        .from('push_notifications')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(maxItems * 2);

      if (params.orderReference) {
        query = query.eq('order_reference', params.orderReference);
      } else if (params.recipientType && params.recipientType !== 'all') {
        query = query.or(`recipient_type.eq.${params.recipientType},recipient_type.eq.all`);
      }

      const { data, error } = await query;
      const rawList = !error && data ? data : [];

      const mapped: PushNotificationRecord[] = rawList.map((d: Record<string, unknown>) => ({
        id: d.id as string,
        recipientType: d.recipient_type as NotificationRecipientType,
        recipientId: d.recipient_id as string | null,
        recipientPhone: d.recipient_phone as string | null,
        orderReference: d.order_reference as string | null,
        title: d.title as string,
        body: d.body as string,
        data: d.data as Record<string, unknown> | null,
        status: d.status as 'queued' | 'sent' | 'delivered' | 'failed',
        errorMessage: d.error_message as string | null,
        createdAt: d.created_at as string
      }));

      // Deduplicate payment ID notification records by transactionId and merge any missing manual_topup_requests for admin
      const seenTxIds = new Set<string>();
      const deduped: PushNotificationRecord[] = [];

      for (const item of mapped) {
        const txFromData =
          item.data && typeof item.data.transactionId === 'string'
            ? item.data.transactionId.trim().toUpperCase()
            : '';
        const txMatch = !txFromData ? item.body.match(/(?:TxID|Payment ID)\s+([A-Z0-9-]+)/i) : null;
        const txId = txFromData || (txMatch ? txMatch[1].toUpperCase() : '');

        if (txId) {
          if (seenTxIds.has(txId)) continue;
          seenTxIds.add(txId);
        }
        deduped.push(item);
      }

      if (params.recipientType === 'admin') {
        try {
          const { data: topupRows } = await supabase
            .from('manual_topup_requests')
            .select('id, rider_id, amount, momo_network, sender_phone, transaction_id, status, created_at, riders(full_name, phone_number)')
            .order('created_at', { ascending: false })
            .limit(maxItems);

          if (Array.isArray(topupRows)) {
            for (const row of topupRows as Array<Record<string, unknown>>) {
              const txId = ((row.transaction_id as string) || '').trim().toUpperCase();
              if (!txId || seenTxIds.has(txId)) continue;
              seenTxIds.add(txId);

              const riderObj = row.riders as { full_name?: string; phone_number?: string } | null;
              const riderName = riderObj?.full_name || 'Rider';
              const riderPhone = riderObj?.phone_number || (row.sender_phone as string) || '';
              const amountStr = Number(row.amount || 0).toFixed(2);
              const network = (row.momo_network as string) || 'MTN MoMo';

              deduped.push({
                id: `topup-notif-${row.id as string}`,
                recipientType: 'admin',
                recipientId: null,
                recipientPhone: riderPhone,
                orderReference: null,
                title: `💰 Deposit Payment ID: GH₵ ${amountStr}`,
                body: `${riderName} (${riderPhone}) sent Payment ID ${txId} (${network})`,
                data: {
                  type: 'manual_topup_request',
                  requestId: row.id,
                  riderId: row.rider_id,
                  riderName,
                  riderPhone,
                  amount: amountStr,
                  momoNetwork: network,
                  transactionId: txId,
                  status: row.status,
                  click_action: '/portal/riders'
                },
                status: 'sent',
                errorMessage: null,
                createdAt: row.created_at as string
              });
            }
          }
        } catch {
          // Ignore if manual_topup_requests table is not accessible
        }
      }

      return deduped
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, maxItems);
    } catch {
      return [];
    }
  }

  /**
   * Triggers a local test notification in the active browser window
   * to verify permission, in-app toast, audio chime, and native notifications.
   */
  public triggerTestNotification(type: 'order' | 'ride' | 'admin' = 'order'): void {
    const testPayloads: Record<string, PushNotificationPayload> = {
      order: {
        title: '🛵 Meyourm Ride Alert (Test)',
        body: 'New ride request nearby: Accra Central to Osu. Tap to view.',
        orderReference: 'OKD-TEST99',
        clickAction: '/rider',
        data: { type: 'test_order' }
      },
      ride: {
        title: '🎉 Rider Assigned! (Test)',
        body: 'Kwame Mensah (Yamaha Crux - GW-4521-22) is heading to your pickup location.',
        orderReference: 'OKD-TEST99',
        clickAction: '/?ref=OKD-TEST99&tab=track',
        data: { type: 'test_ride' }
      },
      admin: {
        title: '🛡️ Meyourm Admin System Notice (Test)',
        body: 'Operator dispatch channels and push services are verified operational.',
        clickAction: '/portal/settings',
        data: { type: 'test_admin' }
      }
    };

    const payload = testPayloads[type] || testPayloads.order;

    // 1. Play audio chime
    playNotificationChime(type === 'admin' ? 'alert' : type === 'order' ? 'order' : 'ride');

    // 2. Display native OS notification if granted
    if (typeof document !== 'undefined') {
      displayNativeNotification(payload);
    }

    // 3. Emit to in-app toast listeners
    this.emitToListeners(payload);
  }
}

export const pushNotificationService = new PushNotificationService();
