import { supabase, isSupabaseConfigured } from '../supabase';
import {
  validateGhanaPhone,
  normalizeGhanaPhone,
  matchStation,
  isOrderVisibleToRiderAtWave,
  MAX_STATION_CHANGES_PER_WEEK,
  MIN_RIDER_BALANCE,
  DEFAULT_COMMISSION_PERCENT,
  MIN_COMMISSION,
  toFriendlyErrorMessage
} from '../../utils';
import { mediaUploadManager } from '../storage/mediaUploadManager';
import { pushNotificationService } from '../firebase/pushNotificationService';
import type {
  RiderProfile,
  RiderVerificationStatus,
  RiderRegistrationPayload,
  RiderLoginPayload,
  AvailableOrderSummary,
  ActiveRiderOrder,
  RiderMetrics,
  WalletTransaction
} from '../../types';

/**
 * Standardize Ghanaian phone number into canonical auth email identifier.
 * Ensures that "+233 24 566 0622", "0245660622", and "024-566-0622"
 * all resolve to the exact same deterministic authentication email.
 */
function phoneToAuthEmail(phone: string): string {
  const check = validateGhanaPhone(phone);
  let canonicalDigits = '';

  if (check.isValid && check.formatted) {
    // Standardized 10 digits (e.g. 0245660622)
    canonicalDigits = check.formatted.replace(/\D/g, '');
    if (canonicalDigits.startsWith('233')) {
      canonicalDigits = '0' + canonicalDigits.slice(3);
    }
  } else {
    canonicalDigits = phone.replace(/\D/g, '');
  }

  return `rider_${canonicalDigits}@okadabook.com`;
}

export const riderService = {
  /**
   * Register a new independent Okada Rider
   */
  async registerRider(payload: RiderRegistrationPayload): Promise<{ success: boolean; rider?: RiderProfile; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return {
        success: false,
        error: 'Registration is temporarily unavailable. Please try again shortly.'
      };
    }

    // 1. Validate Ghana phone
    const phoneCheck = validateGhanaPhone(payload.phoneNumber);
    if (!phoneCheck.isValid || !phoneCheck.formatted) {
      return {
        success: false,
        error: phoneCheck.error || 'Please enter a valid 10-digit Ghanaian phone number.'
      };
    }
    const normalizedPhone = phoneCheck.formatted;

    // 2. Validate Password
    if (!payload.password || payload.password.length < 6) {
      return {
        success: false,
        error: 'Password must be at least 6 characters long.'
      };
    }

    // 3. Validate Motorcycle Details
    if (!payload.fullName.trim() || !payload.motorcycleRegistration.trim() || !payload.motorcycleModel.trim()) {
      return {
        success: false,
        error: 'Please complete all required motorcycle and personal details.'
      };
    }

    try {
      const canonicalDigits = normalizeGhanaPhone(normalizedPhone);
      const authEmail = phoneToAuthEmail(canonicalDigits || normalizedPhone);
      const duplicateErrorMsg = 'This phone number is already registered. Please sign in instead.';

      // 4a. Server-side SECURITY DEFINER RPC check (bypasses RLS to catch any format variant immediately)
      try {
        const { data: isAlreadyRegistered, error: rpcCheckErr } = await supabase.rpc(
          'check_rider_phone_registered',
          { p_phone: canonicalDigits || normalizedPhone }
        );
        if (!rpcCheckErr && isAlreadyRegistered === true) {
          return {
            success: false,
            error: duplicateErrorMsg
          };
        }
      } catch {
        // Fallback to direct checks below if RPC migration is not yet applied
      }

      // 4b. Direct fallback duplicate check in riders table across formatted & unformatted variants
      const phoneVariants = Array.from(new Set([normalizedPhone, canonicalDigits].filter(Boolean)));
      const { data: existingRider } = await supabase
        .from('riders')
        .select('id')
        .in('phone_number', phoneVariants)
        .limit(1)
        .maybeSingle();

      if (existingRider) {
        return {
          success: false,
          error: duplicateErrorMsg
        };
      }

      // 5. Sign up rider with Supabase Auth
      let authUser = null;
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email: authEmail,
        password: payload.password,
        options: {
          data: {
            role: 'rider',
            full_name: payload.fullName.trim(),
            phone: normalizedPhone
          }
        }
      });

      // When Supabase email confirmation/obfuscation is enabled, signing up an existing email
      // returns authError = null with an empty identities array (identities.length === 0).
      if (
        !authError &&
        authData?.user &&
        Array.isArray(authData.user.identities) &&
        authData.user.identities.length === 0
      ) {
        return {
          success: false,
          error: duplicateErrorMsg
        };
      }

      if (authError) {
        // Self-healing recovery ONLY for orphaned auth accounts without a rider profile;
        // if a rider profile already exists, strictly reject duplicate registration and sign out.
        if (
          authError.message.toLowerCase().includes('already registered') ||
          authError.message.toLowerCase().includes('already been registered')
        ) {
          const { data: loginData, error: loginErr } = await supabase.auth.signInWithPassword({
            email: authEmail,
            password: payload.password
          });

          if (loginErr || !loginData.user) {
            return {
              success: false,
              error: duplicateErrorMsg
            };
          }

          // Check if profile actually exists
          const { data: existingProfile } = await supabase
            .from('riders')
            .select('id')
            .eq('user_id', loginData.user.id)
            .maybeSingle();

          if (existingProfile) {
            await supabase.auth.signOut().catch(() => {});
            return {
              success: false,
              error: duplicateErrorMsg
            };
          }

          // Found orphaned auth user without rider profile, resume profile creation
          authUser = loginData.user;
        } else {
          return {
            success: false,
            error: toFriendlyErrorMessage(authError, 'We could not create your account right now. Please try again.')
          };
        }
      } else {
        authUser = authData.user;

        // If email confirmation is enabled in Supabase, session will be null and RLS will fail
        if (!authData.session) {
          // Attempt immediate password login in case user was confirmed
          const { data: loginData } = await supabase.auth.signInWithPassword({
            email: authEmail,
            password: payload.password
          });

          if (!loginData?.session) {
            return {
              success: false,
              error: 'We could not finish setting up your account right now. Please contact support for help.'
            };
          }

          // Verify this user does not already own a rider profile
          const { data: existingByUid } = await supabase
            .from('riders')
            .select('id')
            .eq('user_id', loginData.user.id)
            .maybeSingle();

          if (existingByUid) {
            await supabase.auth.signOut().catch(() => {});
            return {
              success: false,
              error: duplicateErrorMsg
            };
          }
        }
      }

      const user = authUser;
      if (!user) {
        return { success: false, error: 'Registration failed. Could not create rider account.' };
      }

      // 6. Upload profile photo if provided
      let profilePhotoPath: string | null = null;
      let profilePhotoUrl: string | null = null;

      if (payload.profilePhotoFile) {
        try {
          const uploadRes = await mediaUploadManager.uploadRiderProfilePhoto(payload.profilePhotoFile, user.id);
          if (uploadRes.success && uploadRes.storagePath) {
            profilePhotoPath = uploadRes.storagePath;
            const { data: pubUrl } = supabase.storage.from('rider-profiles').getPublicUrl(uploadRes.storagePath);
            profilePhotoUrl = pubUrl.publicUrl;
          }
        } catch {
          // non-fatal, proceed with profile creation
        }
      }

      // 7. Insert record into public.riders
      const baseInsertPayload = {
        user_id: user.id,
        full_name: payload.fullName.trim(),
        phone_number: normalizedPhone,
        motorcycle_registration: payload.motorcycleRegistration.trim().toUpperCase(),
        motorcycle_model: payload.motorcycleModel.trim(),
        motorcycle_colour: payload.motorcycleColour.trim(),
        operating_area: payload.operatingArea.trim(),
        profile_photo_path: profilePhotoPath,
        is_available: false,
        verification_status: 'pending'
      };
      const referredByValue = payload.referredBy?.trim() || null;

      let { data: riderRecord, error: riderErr } = await supabase
        .from('riders')
        .insert({
          ...baseInsertPayload,
          referred_by: referredByValue
        })
        .select()
        .single();

      // Graceful fallback if the referred_by column migration has not yet been applied
      if (riderErr && (riderErr.message || '').toLowerCase().includes('referred_by')) {
        const retry = await supabase
          .from('riders')
          .insert(baseInsertPayload)
          .select()
          .single();
        riderRecord = retry.data;
        riderErr = retry.error;
      }

      if (riderErr) {
        const errMsgLower = (riderErr.message || '').toLowerCase();
        if (
          riderErr.code === '23505' ||
          errMsgLower.includes('duplicate') ||
          errMsgLower.includes('unique') ||
          errMsgLower.includes('already registered')
        ) {
          await supabase.auth.signOut().catch(() => {});
          return {
            success: false,
            error: duplicateErrorMsg
          };
        }
        return {
          success: false,
          error: toFriendlyErrorMessage(
            riderErr,
            'We could not complete your registration right now. Please try again.'
          )
        };
      }

      const profile: RiderProfile = {
        id: riderRecord.id,
        userId: riderRecord.user_id,
        fullName: riderRecord.full_name,
        phoneNumber: riderRecord.phone_number,
        motorcycleRegistration: riderRecord.motorcycle_registration,
        motorcycleModel: riderRecord.motorcycle_model,
        motorcycleColour: riderRecord.motorcycle_colour,
        operatingArea: riderRecord.operating_area,
        averageRating:
          (riderRecord as Record<string, unknown>).average_rating != null
            ? Number((riderRecord as Record<string, unknown>).average_rating)
            : null,
        totalRatings: Number((riderRecord as Record<string, unknown>).total_ratings) || 0,
        walletBalance: Number((riderRecord as Record<string, unknown>).wallet_balance) || 0,
        freeRidesRemaining:
          (riderRecord as Record<string, unknown>).free_rides_remaining != null
            ? Number((riderRecord as Record<string, unknown>).free_rides_remaining)
            : 2,
        stationChangeCount: (riderRecord as Record<string, unknown>).station_change_count as number | undefined ?? 0,
        stationChangeWeekStart: (riderRecord as Record<string, unknown>).station_change_week_start as string | null ?? null,
        profilePhotoPath: riderRecord.profile_photo_path,
        profilePhotoUrl,
        isAvailable: riderRecord.is_available,
        canDeliverParcels: Boolean((riderRecord as Record<string, unknown>).can_deliver_parcels),
        referredBy: ((riderRecord as Record<string, unknown>).referred_by as string | null) ?? referredByValue,
        verificationStatus: (riderRecord.verification_status || 'pending') as RiderVerificationStatus,
        verificationSubmittedAt: riderRecord.verification_submitted_at,
        verifiedAt: riderRecord.verified_at,
        verifiedBy: riderRecord.verified_by,
        verificationNotes: riderRecord.verification_notes,
        createdAt: riderRecord.created_at,
        updatedAt: riderRecord.updated_at
      };

      return { success: true, rider: profile };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not complete your registration right now. Please try again.')
      };
    }
  },

  /**
   * Log in an existing rider using phone number and password
   */
  async loginRider(
    payload: RiderLoginPayload
  ): Promise<{ success: boolean; rider?: RiderProfile; error?: string; mustChangePassword?: boolean }> {
    if (!isSupabaseConfigured || !supabase) {
      return {
        success: false,
        error: 'Sign-in is temporarily unavailable. Please try again shortly.'
      };
    }

    const phoneCheck = validateGhanaPhone(payload.phoneNumber);
    if (!phoneCheck.isValid || !phoneCheck.formatted || !payload.password) {
      return { success: false, error: 'Wrong login details' };
    }

    try {
      const authEmail = phoneToAuthEmail(phoneCheck.formatted);

      const { data: authData, error: authErr } = await supabase.auth.signInWithPassword({
        email: authEmail,
        password: payload.password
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

      // Fetch rider profile
      const { data: riderRecord, error: profileErr } = await supabase
        .from('riders')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (profileErr || !riderRecord) {
        return {
          success: false,
          error: 'Wrong login details'
        };
      }

      let profilePhotoUrl: string | null = null;
      if (riderRecord.profile_photo_path) {
        const { data: pUrl } = supabase.storage.from('rider-profiles').getPublicUrl(riderRecord.profile_photo_path);
        profilePhotoUrl = pUrl.publicUrl;
      }

      const profile: RiderProfile = {
        id: riderRecord.id,
        userId: riderRecord.user_id,
        fullName: riderRecord.full_name,
        phoneNumber: riderRecord.phone_number,
        motorcycleRegistration: riderRecord.motorcycle_registration,
        motorcycleModel: riderRecord.motorcycle_model,
        motorcycleColour: riderRecord.motorcycle_colour,
        operatingArea: riderRecord.operating_area,
        averageRating:
          (riderRecord as Record<string, unknown>).average_rating != null
            ? Number((riderRecord as Record<string, unknown>).average_rating)
            : null,
        totalRatings: Number((riderRecord as Record<string, unknown>).total_ratings) || 0,
        walletBalance: Number((riderRecord as Record<string, unknown>).wallet_balance) || 0,
        freeRidesRemaining:
          (riderRecord as Record<string, unknown>).free_rides_remaining != null
            ? Number((riderRecord as Record<string, unknown>).free_rides_remaining)
            : 2,
        stationChangeCount: (riderRecord as Record<string, unknown>).station_change_count as number | undefined ?? 0,
        stationChangeWeekStart: (riderRecord as Record<string, unknown>).station_change_week_start as string | null ?? null,
        profilePhotoPath: riderRecord.profile_photo_path,
        profilePhotoUrl,
        isAvailable: riderRecord.is_available,
        canDeliverParcels: Boolean((riderRecord as Record<string, unknown>).can_deliver_parcels),
        referredBy: ((riderRecord as Record<string, unknown>).referred_by as string | null) ?? null,
        verificationStatus: (riderRecord.verification_status || 'pending') as RiderVerificationStatus,
        verificationSubmittedAt: riderRecord.verification_submitted_at,
        verifiedAt: riderRecord.verified_at,
        verifiedBy: riderRecord.verified_by,
        verificationNotes: riderRecord.verification_notes,
        createdAt: riderRecord.created_at,
        updatedAt: riderRecord.updated_at
      };

      const mustChange =
        Boolean((user.app_metadata as Record<string, unknown> | undefined)?.must_change_password) ||
        Boolean((user.user_metadata as Record<string, unknown> | undefined)?.must_change_password);

      return {
        success: true,
        rider: profile,
        mustChangePassword: mustChange
      };
    } catch {
      return { success: false, error: 'Wrong login details' };
    }
  },

  /**
   * Rider "Forgot password?" request.
   * Always resolves as success so it never reveals whether a phone number is registered.
   * An admin will call the rider on their registered number to verify and reset.
   */
  async requestPasswordReset(phone: string): Promise<{ success: boolean }> {
    if (!isSupabaseConfigured || !supabase) return { success: true };
    try {
      const canonical = normalizeGhanaPhone(phone);
      await supabase.rpc('request_rider_password_reset', { p_phone: canonical || phone.trim() });
    } catch {
      // Intentionally silent — identical response for every input
    }
    return { success: true };
  },

  /**
   * Set a new password for the currently signed-in rider and clear the tamper-proof
   * "must change password" flag set by an admin-assisted reset.
   */
  async setNewPassword(newPassword: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service unavailable. Please try again.' };
    }
    if (!newPassword || newPassword.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters.' };
    }
    try {
      // Prefer server-side RPC so raw_app_meta_data.must_change_password is cleared atomically
      const { data: rpcData, error: rpcErr } = await supabase.rpc('rider_complete_password_reset', {
        p_new_password: newPassword
      });

      if (!rpcErr && rpcData) {
        if (!rpcData.success) {
          return { success: false, error: rpcData.error || 'Could not update password. Please try again.' };
        }
        // Refresh JWT session so updated app_metadata is reflected immediately
        await supabase.auth.refreshSession().catch(() => {});
        return { success: true };
      }

      // Fallback if RPC migration hasn't been applied yet
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
        data: { must_change_password: false }
      });
      if (error) {
        const msg = error.message.toLowerCase();
        if (msg.includes('different from the old') || msg.includes('same')) {
          return { success: false, error: 'Choose a new password that is different from the temporary one.' };
        }
        return { success: false, error: 'Could not update password. Please try again.' };
      }
      return { success: true };
    } catch {
      return { success: false, error: 'Could not update password. Please try again.' };
    }
  },

  /**
   * Voluntary password change from the Rider Dashboard (verifies current password first)
   */
  async changeRiderPassword(
    phoneNumber: string,
    currentPassword: string,
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service unavailable. Please try again.' };
    }
    if (!currentPassword) {
      return { success: false, error: 'Enter your current password.' };
    }
    if (!newPassword || newPassword.length < 6) {
      return { success: false, error: 'New password must be at least 6 characters.' };
    }
    if (currentPassword === newPassword) {
      return { success: false, error: 'New password must be different from your current password.' };
    }
    try {
      const authEmail = phoneToAuthEmail(phoneNumber);
      const { error: verifyErr } = await supabase.auth.signInWithPassword({
        email: authEmail,
        password: currentPassword
      });
      if (verifyErr) {
        return { success: false, error: 'Current password is incorrect.' };
      }
      return this.setNewPassword(newPassword);
    } catch {
      return { success: false, error: 'Could not update password. Please try again.' };
    }
  },

  /**
   * Log out rider
   */
  async logoutRider(): Promise<void> {
    if (supabase) {
      await supabase.auth.signOut();
    }
  },

  /**
   * Get current authenticated rider profile
   */
  async getCurrentRider(): Promise<RiderProfile | null> {
    if (!isSupabaseConfigured || !supabase) return null;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData?.session?.user;
      if (!user) return null;

      // A rider with an admin-issued temporary password must sign in again and choose
      // a new password before a session can be restored.
      if (
        (user.app_metadata as Record<string, unknown> | undefined)?.must_change_password ||
        (user.user_metadata as Record<string, unknown> | undefined)?.must_change_password
      ) {
        await supabase.auth.signOut().catch(() => {});
        return null;
      }

      const { data: riderRecord } = await supabase
        .from('riders')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (!riderRecord) return null;

      let profilePhotoUrl: string | null = null;
      if (riderRecord.profile_photo_path) {
        const { data: pUrl } = supabase.storage.from('rider-profiles').getPublicUrl(riderRecord.profile_photo_path);
        profilePhotoUrl = pUrl.publicUrl;
      }

      return {
        id: riderRecord.id,
        userId: riderRecord.user_id,
        fullName: riderRecord.full_name,
        phoneNumber: riderRecord.phone_number,
        motorcycleRegistration: riderRecord.motorcycle_registration,
        motorcycleModel: riderRecord.motorcycle_model,
        motorcycleColour: riderRecord.motorcycle_colour,
        operatingArea: riderRecord.operating_area,
        averageRating:
          (riderRecord as Record<string, unknown>).average_rating != null
            ? Number((riderRecord as Record<string, unknown>).average_rating)
            : null,
        totalRatings: Number((riderRecord as Record<string, unknown>).total_ratings) || 0,
        walletBalance: Number((riderRecord as Record<string, unknown>).wallet_balance) || 0,
        freeRidesRemaining:
          (riderRecord as Record<string, unknown>).free_rides_remaining != null
            ? Number((riderRecord as Record<string, unknown>).free_rides_remaining)
            : 2,
        stationChangeCount: (riderRecord as Record<string, unknown>).station_change_count as number | undefined ?? 0,
        stationChangeWeekStart: (riderRecord as Record<string, unknown>).station_change_week_start as string | null ?? null,
        profilePhotoPath: riderRecord.profile_photo_path,
        profilePhotoUrl,
        isAvailable: riderRecord.is_available,
        canDeliverParcels: Boolean((riderRecord as Record<string, unknown>).can_deliver_parcels),
        referredBy: ((riderRecord as Record<string, unknown>).referred_by as string | null) ?? null,
        verificationStatus: (riderRecord.verification_status || 'pending') as RiderVerificationStatus,
        verificationSubmittedAt: riderRecord.verification_submitted_at,
        verifiedAt: riderRecord.verified_at,
        verifiedBy: riderRecord.verified_by,
        verificationNotes: riderRecord.verification_notes,
        createdAt: riderRecord.created_at,
        updatedAt: riderRecord.updated_at
      };
    } catch {
      return null;
    }
  },

  /**
   * Toggle rider online/offline availability
   */
  async toggleAvailability(isAvailable: boolean): Promise<{
    success: boolean;
    isAvailable: boolean;
    insufficientBalance?: boolean;
    walletBalance?: number;
    error?: string;
  }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, isAvailable, error: 'We could not update your status right now. Please try again.' };
    }

    try {
      const { data: userData } = await supabase.auth.getUser();
      if (!userData?.user) {
        return { success: false, isAvailable, error: 'Your session has expired. Please sign in again.' };
      }

      // Check if rider account is suspended OR has < GH₵ 3.00 (0.00) wallet balance before going online
      if (isAvailable) {
        const { data: riderRec } = await supabase
          .from('riders')
          .select('verification_status, wallet_balance, free_rides_remaining')
          .eq('user_id', userData.user.id)
          .maybeSingle();

        if (riderRec?.verification_status && ['suspended', 'rejected'].includes(riderRec.verification_status)) {
          return {
            success: false,
            isAvailable: false,
            error: 'Your rider account is currently restricted. Please contact Meyourm Support for help.'
          };
        }

        if (!riderRec?.verification_status || riderRec.verification_status !== 'approved') {
          return {
            success: false,
            isAvailable: false,
            error: 'Your account is waiting for verification. Our team will approve you shortly so you can go online.'
          };
        }

        const currentBalance = Number((riderRec as Record<string, unknown> | null)?.wallet_balance) || 0;
        const freeRides = Number((riderRec as Record<string, unknown> | null)?.free_rides_remaining) || 0;
        if (currentBalance < MIN_RIDER_BALANCE && freeRides <= 0) {
          // Ensure rider is forced offline in database
          await supabase
            .from('riders')
            .update({ is_available: false })
            .eq('user_id', userData.user.id);

          return {
            success: false,
            isAvailable: false,
            insufficientBalance: true,
            walletBalance: currentBalance,
            error: `Your account balance is GH₵ ${currentBalance.toFixed(2)}. You have been sent offline — please top up your wallet to go online and receive rides.`
          };
        }
      }

      const { error } = await supabase
        .from('riders')
        .update({ is_available: isAvailable })
        .eq('user_id', userData.user.id);

      if (error) {
        return {
          success: false,
          isAvailable: !isAvailable,
          error: toFriendlyErrorMessage(error, 'We could not update your status right now. Please try again.')
        };
      }

      return { success: true, isAvailable };
    } catch (err: unknown) {
      return {
        success: false,
        isAvailable: !isAvailable,
        error: toFriendlyErrorMessage(err, 'We could not update your status right now. Please try again.')
      };
    }
  },

  /**
   * Change rider's current moto station (max 2 changes per 7-day rolling week)
   */
  async changeStation(newStationName: string): Promise<{
    success: boolean;
    operatingArea?: string;
    changesRemaining?: number;
    error?: string;
  }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'We could not update your station right now. Please try again.' };
    }

    const matched = matchStation(newStationName);
    if (!matched) {
      return { success: false, error: 'Please select a valid Kadjebi moto station.' };
    }

    try {
      // 1. Prefer server-enforced RPC (strictly enforces 2/week limit in Postgres)
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('change_rider_station', {
        p_new_station: matched.name
      });

      if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
        const resObj = rpcRes as {
          success?: boolean;
          operating_area?: string;
          changes_remaining?: number;
          error?: string;
        };
        if (resObj.success) {
          return {
            success: true,
            operatingArea: resObj.operating_area || matched.name,
            changesRemaining: resObj.changes_remaining
          };
        }
        return {
          success: false,
          changesRemaining: resObj.changes_remaining,
          error: resObj.error || 'Could not change station.'
        };
      }

      // 2. Client-guarded fallback if SQL migration hasn't been run yet
      const { data: userData } = await supabase.auth.getUser();
      if (!userData?.user) {
        return { success: false, error: 'Your session has expired. Please sign in again.' };
      }

      const storageKey = `manna_rider_station_changes_${userData.user.id}`;
      let count = 0;
      let weekStartMs = Date.now();
      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          const saved = JSON.parse(window.localStorage.getItem(storageKey) || 'null');
          if (saved && typeof saved.weekStartMs === 'number' && Date.now() - saved.weekStartMs < 7 * 86400 * 1000) {
            count = Number(saved.count) || 0;
            weekStartMs = saved.weekStartMs;
          }
        } catch {
          // ignore
        }
      }

      if (count >= MAX_STATION_CHANGES_PER_WEEK) {
        return {
          success: false,
          changesRemaining: 0,
          error: `You have used your ${MAX_STATION_CHANGES_PER_WEEK} station changes for this week.`
        };
      }

      const { error: updateErr } = await supabase
        .from('riders')
        .update({ operating_area: matched.name })
        .eq('user_id', userData.user.id);

      if (updateErr) {
        return {
          success: false,
          error: toFriendlyErrorMessage(updateErr, 'We could not update your station right now. Please try again.')
        };
      }

      const nextCount = count + 1;
      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          window.localStorage.setItem(storageKey, JSON.stringify({ count: nextCount, weekStartMs }));
        } catch {
          // ignore
        }
      }

      return {
        success: true,
        operatingArea: matched.name,
        changesRemaining: Math.max(0, MAX_STATION_CHANGES_PER_WEEK - nextCount)
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not update your station right now. Please try again.')
      };
    }
  },

  /**
   * Fetch available customer orders for online riders (Privacy-Safe)
   * Riders with < GH₵ 3.00 (0.00) wallet balance are automatically sent offline and receive 0 orders.
   */
  async getAvailableOrders(): Promise<AvailableOrderSummary[]> {
    if (!isSupabaseConfigured || !supabase) return [];

    try {
      const currentRider = await this.getCurrentRider();
      if (!currentRider) return [];

      // If rider balance is 0.00 (< GH₵ 3.00), automatically send offline and block new rides
      if ((currentRider.walletBalance ?? 0) < MIN_RIDER_BALANCE) {
        if (currentRider.isAvailable) {
          await supabase
            .from('riders')
            .update({ is_available: false })
            .eq('id', currentRider.id);
        }
        return [];
      }

      if (!currentRider.isAvailable || currentRider.verificationStatus !== 'approved') {
        return [];
      }

      // 1. Try secure RPC function (omits phone numbers, verifies rider is online, applies wave filter)
      const { data: rpcData, error: rpcError } = await supabase.rpc('get_available_orders');

      if (!rpcError && Array.isArray(rpcData)) {
        const mappedRpcOrders: AvailableOrderSummary[] = rpcData.map((o: Record<string, unknown>) => ({
          id: o.id as string,
          orderReference: o.order_reference as string,
          orderType: o.order_type as 'text' | 'voice',
          serviceType: (o.service_type as 'ride' | 'delivery') || 'ride',
          orderDescription: (o.order_description as string) || null,
          voiceRecordingPath: (o.voice_recording_path as string) || null,
          customerComment: (o.customer_comment as string) || null,
          pickupStation:
            (o.pickup_station as string | null) ||
            (o.pickup_area as string | null) ||
            matchStation((o.order_description as string) || '')?.name ||
            null,
          pickupArea: (o.pickup_area as string | null) || null,
          dropoffArea: (o.dropoff_area as string | null) || null,
          fareAmount: o.fare_amount != null ? Number(o.fare_amount) : null,
          createdAt: o.created_at as string
        }));

        return mappedRpcOrders.filter(
          (o) => o.serviceType !== 'delivery' || Boolean(currentRider.canDeliverParcels)
        );
      }

      // 2. Direct fallback query (protects customer phone and applies station wave filter client-side)

      const { data, error } = await supabase
        .from('orders')
        .select('id, order_reference, order_type, service_type, order_description, voice_recording_path, customer_comment, pickup_station, pickup_area, dropoff_area, fare_amount, created_at')
        .eq('status', 'pending')
        .is('rider_id', null)
        .order('created_at', { ascending: false })
        .limit(25);

      if (error || !data) return [];

      return data
        .map((o) => {
          const rec = o as Record<string, unknown>;
          const pickupStation =
            (rec.pickup_station as string | null) ||
            (rec.pickup_area as string | null) ||
            matchStation(o.order_description || '')?.name ||
            null;
          return {
            id: o.id,
            orderReference: o.order_reference,
            orderType: o.order_type as 'text' | 'voice',
            serviceType: (rec.service_type as 'ride' | 'delivery') || 'ride',
            orderDescription: o.order_description,
            voiceRecordingPath: o.voice_recording_path,
            customerComment: (rec.customer_comment as string | null) ?? null,
            pickupStation,
            pickupArea: (rec.pickup_area as string | null) ?? null,
            dropoffArea: (rec.dropoff_area as string | null) ?? null,
            fareAmount: rec.fare_amount != null ? Number(rec.fare_amount) : null,
            createdAt: o.created_at
          };
        })
        .filter(
          (o) =>
            (o.serviceType !== 'delivery' || Boolean(currentRider.canDeliverParcels)) &&
            isOrderVisibleToRiderAtWave(o.pickupStation, currentRider.operatingArea, o.createdAt)
        );
    } catch {
      return [];
    }
  },

  /**
   * Fetch orders currently assigned to this rider
   * Uses resolved rider.id (public.riders.id)
   */
  async getActiveOrders(): Promise<ActiveRiderOrder[]> {
    if (!isSupabaseConfigured || !supabase) return [];

    try {
      const rider = await this.getCurrentRider();
      if (!rider) return [];

      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('rider_id', rider.id)
        .eq('status', 'accepted')
        .order('accepted_at', { ascending: false });

      if (error || !data) return [];

      return data.map((o) => {
        const rec = o as Record<string, unknown>;
        return {
          id: o.id,
          orderReference: o.order_reference,
          customerPhone: o.customer_phone,
          orderType: o.order_type as 'text' | 'voice',
          serviceType: (rec.service_type as 'ride' | 'delivery') || 'ride',
          orderDescription: o.order_description,
          voiceRecordingPath: o.voice_recording_path,
          customerComment: (rec.customer_comment as string | null) ?? null,
          pickupArea: (rec.pickup_area as string | null) ?? null,
          dropoffArea: (rec.dropoff_area as string | null) ?? null,
          fareAmount: rec.fare_amount != null ? Number(rec.fare_amount) : null,
          status: o.status,
          createdAt: o.created_at,
          acceptedAt: o.accepted_at || o.created_at
        };
      });
    } catch {
      return [];
    }
  },

  /**
   * Rider rejects / passes on a pending order.
   * Hides the order from this rider while keeping it available for other riders.
   */
  async rejectOrder(
    orderId: string,
    reason?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: true };
    }

    try {
      const { data, error } = await supabase.rpc('reject_order', {
        p_order_id: orderId,
        p_reason: reason?.trim() || null
      });

      if (error) {
        // Graceful fallback if SQL migration hasn't been applied yet
        if (error.message?.toLowerCase().includes('reject_order')) {
          return { success: true };
        }
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not pass on this ride right now. Please try again.')
        };
      }

      if (data && typeof data === 'object' && (data as { success?: boolean }).success === false) {
        return {
          success: false,
          error: toFriendlyErrorMessage(
            (data as { error?: string }).error,
            'We could not pass on this ride right now.'
          )
        };
      }

      return { success: true };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not pass on this ride right now. Please try again.')
      };
    }
  },

  /**
   * Concurrency-safe Order Acceptance (Atomic database row-lock update)
   */
  async acceptOrder(orderId: string): Promise<{
    success: boolean;
    order?: ActiveRiderOrder;
    insufficientBalance?: boolean;
    autoOffline?: boolean;
    walletBalance?: number;
    freeRidesRemaining?: number;
    chargedAmount?: number;
    error?: string;
  }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again.' };
    }

    try {
      // Enforce parcel delivery permission before accepting
      const [currentRider, orderCheck] = await Promise.all([
        this.getCurrentRider(),
        supabase.from('orders').select('service_type').eq('id', orderId).maybeSingle()
      ]);

      if (
        orderCheck.data?.service_type === 'delivery' &&
        !currentRider?.canDeliverParcels
      ) {
        return {
          success: false,
          error: 'Only admin-approved parcel riders can accept parcel delivery requests.'
        };
      }

      // Invoke atomic accept_order RPC
      const { data, error } = await supabase.rpc('accept_order', {
        p_order_id: orderId
      });

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not accept this ride right now. Please try again.')
        };
      }

      if (!data || !data.success) {
        const isInsufficient = data?.code === 'INSUFFICIENT_BALANCE';
        return {
          success: false,
          insufficientBalance: isInsufficient,
          autoOffline: Boolean(data?.auto_offline || data?.autoOffline || isInsufficient),
          walletBalance: data?.wallet_balance != null ? Number(data.wallet_balance) : undefined,
          error: toFriendlyErrorMessage(
            data?.error,
            'This ride is no longer available. Another rider may have just taken it.'
          )
        };
      }

      let resolvedBalance: number | undefined =
        data.walletBalance != null ? Number(data.walletBalance) : undefined;
      let resolvedFreeRides: number | undefined =
        data.freeRidesRemaining != null ? Number(data.freeRidesRemaining) : 0;
      let resolvedCharge: number | undefined =
        data.chargedAmount != null ? Number(data.chargedAmount) : 3;

      // Sync latest rider profile if RPC did not return updated walletBalance directly
      if (resolvedBalance === undefined) {
        const freshProfile = await this.getCurrentRider();
        if (freshProfile) {
          resolvedBalance = freshProfile.walletBalance ?? 0;
          resolvedFreeRides = freshProfile.freeRidesRemaining ?? 0;
        }
      }

      // If rider balance is now < GH₵ 3.00 (e.g. 0.00), force them offline automatically
      const shouldAutoOffline = Boolean(
        data.autoOffline || data.auto_offline || (resolvedBalance !== undefined && resolvedBalance < MIN_RIDER_BALANCE)
      );
      if (shouldAutoOffline) {
        await this.toggleAvailability(false).catch(() => {});
      }

      return {
        success: true,
        autoOffline: shouldAutoOffline,
        walletBalance: resolvedBalance,
        freeRidesRemaining: resolvedFreeRides,
        chargedAmount: resolvedCharge,
        order: {
          id: data.order.id,
          orderReference: data.order.orderReference,
          customerPhone: data.order.customerPhone,
          orderType: data.order.orderType,
          serviceType: data.order.serviceType || 'ride',
          orderDescription: data.order.orderDescription,
          voiceRecordingPath: data.order.voiceRecordingPath,
          customerComment: data.order.customerComment ?? data.order.customer_comment ?? null,
          pickupArea: data.order.pickupArea ?? null,
          dropoffArea: data.order.dropoffArea ?? null,
          fareAmount: data.order.fareAmount != null ? Number(data.order.fareAmount) : null,
          status: data.order.status,
          createdAt: data.order.createdAt,
          acceptedAt: data.order.acceptedAt
        }
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not accept this ride right now. Please try again.')
      };
    }
  },

  /**
   * Mark an accepted order as completed
   */
  async completeOrder(orderId: string): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again.' };
    }

    try {
      const { data, error } = await supabase.rpc('complete_order', {
        p_order_id: orderId
      });

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not mark this ride as completed right now. Please try again.')
        };
      }

      if (!data || !data.success) {
        return {
          success: false,
          error: toFriendlyErrorMessage(data?.error, 'We could not mark this ride as completed right now.')
        };
      }

      return { success: true };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not mark this ride as completed right now. Please try again.')
      };
    }
  },

  /**
   * Get metrics for today's rides
   * Uses resolved rider.id (public.riders.id)
   */
  async getTodayMetrics(): Promise<RiderMetrics> {
    if (!isSupabaseConfigured || !supabase) {
      return { todayCompletedCount: 0, todayAcceptedCount: 0 };
    }

    try {
      const rider = await this.getCurrentRider();
      if (!rider) return { todayCompletedCount: 0, todayAcceptedCount: 0 };

      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);

      const { data: completedData } = await supabase
        .from('orders')
        .select('id')
        .eq('rider_id', rider.id)
        .eq('status', 'completed')
        .gte('created_at', todayStart.toISOString());

      const { data: activeData } = await supabase
        .from('orders')
        .select('id')
        .eq('rider_id', rider.id)
        .eq('status', 'accepted');

      return {
        todayCompletedCount: completedData ? completedData.length : 0,
        todayAcceptedCount: activeData ? activeData.length : 0
      };
    } catch {
      return { todayCompletedCount: 0, todayAcceptedCount: 0 };
    }
  },

  /**
   * Generate temporary signed URL to listen to customer voice request
   */
  async getVoiceAudioUrl(path: string): Promise<string | null> {
    if (!isSupabaseConfigured || !supabase || !path) return null;
    try {
      const { data, error } = await supabase.storage.from('order-recordings').createSignedUrl(path, 3600);
      if (error || !data) return null;
      return data.signedUrl;
    } catch {
      return null;
    }
  },

  /**
   * Fetch recent wallet transactions for the logged-in rider
   */
  async getWalletTransactions(limit = 20): Promise<WalletTransaction[]> {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const rider = await this.getCurrentRider();
      if (!rider) return [];

      const { data, error } = await supabase
        .from('wallet_transactions')
        .select('*')
        .eq('rider_id', rider.id)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data) return [];

      return data.map((tx: Record<string, unknown>) => ({
        id: tx.id as string,
        riderId: tx.rider_id as string,
        orderReference: (tx.order_reference as string) || null,
        type: tx.type as WalletTransaction['type'],
        amount: Number(tx.amount) || 0,
        balanceAfter: Number(tx.balance_after) || 0,
        paystackReference: (tx.paystack_reference as string) || null,
        description: (tx.description as string) || '',
        createdAt: tx.created_at as string
      }));
    } catch {
      return [];
    }
  },

  /**
   * Initialize a Paystack MoMo/Card wallet top-up via secure Edge Function
   */
  async initializePaystackTopup(amountGhs: number): Promise<{
    success: boolean;
    authorizationUrl?: string;
    reference?: string;
    error?: string;
  }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Payments are temporarily unavailable. Please try again shortly.' };
    }
    try {
      const callbackUrl =
        typeof window !== 'undefined' ? `${window.location.origin}/rider` : undefined;

      const { data, error } = await supabase.functions.invoke('paystack-initialize', {
        body: { amount: amountGhs, callbackUrl }
      });

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not start your payment right now. Please try again.')
        };
      }
      if (!data?.success || !data?.authorizationUrl) {
        return {
          success: false,
          error: toFriendlyErrorMessage(data?.error, 'We could not start your payment right now. Please try again.')
        };
      }

      return {
        success: true,
        authorizationUrl: data.authorizationUrl,
        reference: data.reference
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not start your payment right now. Please try again.')
      };
    }
  },

  /**
   * Verify a completed Paystack top-up and credit the rider's wallet
   */
  async verifyPaystackTopup(reference: string): Promise<{
    success: boolean;
    amountCredited?: number;
    walletBalance?: number;
    error?: string;
  }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }
    try {
      const { data, error } = await supabase.functions.invoke('paystack-verify', {
        body: { reference }
      });

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not confirm your payment yet. Please try again shortly.')
        };
      }
      if (!data?.success) {
        return {
          success: false,
          error: toFriendlyErrorMessage(data?.error, 'We could not confirm your payment yet. Please try again shortly.')
        };
      }

      return {
        success: true,
        amountCredited: Number(data.amountCredited) || 0,
        walletBalance: Number(data.walletBalance) || 0
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not confirm your payment yet. Please try again shortly.')
      };
    }
  },

  /**
   * Submit a refund request for a cancelled / no-show accepted order (reviewed by Support)
   */
  async requestOrderRefund(orderId: string, reason: string): Promise<{
    success: boolean;
    message?: string;
    error?: string;
  }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }
    try {
      const { data, error } = await supabase.rpc('request_order_refund', {
        p_order_id: orderId,
        p_reason: reason.trim()
      });

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not send your request right now. Please try again.')
        };
      }
      if (!data?.success) {
        return {
          success: false,
          error: toFriendlyErrorMessage(data?.error, 'We could not send your request right now. Please try again.')
        };
      }

      return {
        success: true,
        message: data.message || 'Request submitted. Support will review and update your wallet.'
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not send your request right now. Please try again.')
      };
    }
  },

  /**
   * Fetch Manna's official MoMo payment details for manual top-up
   */
  async getPaymentSettings(): Promise<{
    momoNumber: string;
    momoName: string;
    momoNetwork: string;
    feePerRide: number;
    commissionPercent: number;
    minCommission: number;
  }> {
    const fallback = {
      momoNumber: '0245660622',
      momoName: 'Meyourm Enterprise',
      momoNetwork: 'MTN MoMo',
      feePerRide: MIN_COMMISSION,
      commissionPercent: DEFAULT_COMMISSION_PERCENT,
      minCommission: MIN_COMMISSION
    };
    if (!isSupabaseConfigured || !supabase) return fallback;
    try {
      const { data, error } = await supabase
        .from('platform_payment_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle();

      if (error || !data) return fallback;
      const rec = data as Record<string, unknown>;
      const minCommission =
        rec.min_commission != null ? Number(rec.min_commission) : MIN_COMMISSION;
      return {
        momoNumber: (rec.momo_number as string) || fallback.momoNumber,
        momoName: (rec.momo_name as string) || fallback.momoName,
        momoNetwork: (rec.momo_network as string) || fallback.momoNetwork,
        feePerRide: minCommission,
        commissionPercent:
          rec.commission_percent != null
            ? Number(rec.commission_percent)
            : DEFAULT_COMMISSION_PERCENT,
        minCommission
      };
    } catch {
      return fallback;
    }
  },

  /**
   * Fetch the rider's recent manual MoMo top-up requests (pending/approved/rejected)
   */
  async getManualTopupRequests(limit = 5): Promise<
    Array<{
      id: string;
      amount: number;
      momoNetwork: string;
      transactionId: string;
      status: 'pending' | 'approved' | 'rejected';
      createdAt: string;
    }>
  > {
    if (!isSupabaseConfigured || !supabase) return [];
    try {
      const rider = await this.getCurrentRider();
      if (!rider) return [];

      const { data, error } = await supabase
        .from('manual_topup_requests')
        .select('id, amount, momo_network, transaction_id, status, created_at')
        .eq('rider_id', rider.id)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data) return [];
      return data.map((row: Record<string, unknown>) => ({
        id: row.id as string,
        amount: Number(row.amount) || 0,
        momoNetwork: (row.momo_network as string) || 'MTN MoMo',
        transactionId: (row.transaction_id as string) || '',
        status: (row.status as 'pending' | 'approved' | 'rejected') || 'pending',
        createdAt: row.created_at as string
      }));
    } catch {
      return [];
    }
  },

  /**
   * Submit a manual MoMo top-up with the rider's MoMo SMS Transaction ID
   */
  async submitManualTopup(params: {
    amount: number;
    momoNetwork: string;
    senderPhone: string;
    transactionId: string;
  }): Promise<{ success: boolean; requestId?: string; message?: string; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: false, error: 'Service is temporarily unavailable. Please try again shortly.' };
    }
    try {
      const cleanTx = params.transactionId.trim().toUpperCase().replace(/\s+/g, '');
      const { data, error } = await supabase.rpc('submit_manual_topup_request', {
        p_amount: params.amount,
        p_momo_network: params.momoNetwork,
        p_sender_phone: params.senderPhone,
        p_transaction_id: cleanTx
      });

      if (error) {
        return {
          success: false,
          error: toFriendlyErrorMessage(error, 'We could not submit your top-up right now. Please try again.')
        };
      }
      if (!data?.success) {
        const rawErr = (data?.error as string | undefined) || 'We could not submit your top-up right now. Please try again.';
        return {
          success: false,
          error: toFriendlyErrorMessage(rawErr.replace(/\bManna\b/g, 'Meyourm'), 'We could not submit your top-up right now. Please try again.')
        };
      }

      // Ensure a notification record is created for Admin & Rider when a rider sends a payment ID
      try {
        const rider = await this.getCurrentRider();
        await pushNotificationService.notifyManualTopupSubmitted({
          requestId: data.request_id as string | undefined,
          riderId: rider?.id,
          riderUserId: rider?.userId,
          riderName: rider?.fullName || 'Rider',
          riderPhone: rider?.phoneNumber || params.senderPhone,
          amount: params.amount,
          momoNetwork: params.momoNetwork,
          transactionId: cleanTx,
          skipAdminRecord: Boolean(data.notification_recorded)
        });
      } catch {
        // Non-fatal if notification record was already created by the RPC
      }

      const rawMsg =
        (data.message as string | undefined) ||
        'Top-up submitted! Meyourm Support will confirm your MoMo payment and credit your wallet shortly.';

      return {
        success: true,
        requestId: data.request_id as string | undefined,
        message: rawMsg.replace(/\bManna\b/g, 'Meyourm')
      };
    } catch (err: unknown) {
      return {
        success: false,
        error: toFriendlyErrorMessage(err, 'We could not submit your top-up right now. Please try again.')
      };
    }
  }
};
