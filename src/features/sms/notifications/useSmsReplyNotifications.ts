// React Query wiring for the top-bar SMS reply bell.
//
// Reads unread patient replies for the WORKING office (useOfficeScope) — the
// selected office is the default read filter for day-data; with no office
// selected the server's own scope applies. Polls while the tab is visible.

import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listSmsMessages, markSmsRepliesRead } from "@/api/generated/endpoints/communications/communications";
import { officeFilter, useOfficeScope } from "@/features/office-scope";
import { SMS_MODE } from "../smsService";
import {
  groupUnreadReplies,
  SMS_NOTIFICATION_PAGE_SIZE,
  SMS_NOTIFICATION_POLL_MS,
  smsNotificationKeys,
} from "./smsReplyNotifications";

export function useSmsReplyNotifications({ enabled = true }: { enabled?: boolean } = {}) {
  const qc = useQueryClient();
  const { office_id, office } = useOfficeScope();
  // The local simulation transport has no server rows to notify about.
  const active = enabled && SMS_MODE === "api";

  const query = useQuery({
    queryKey: smsNotificationKeys.office(office_id),
    queryFn: () =>
      listSmsMessages({
        ...officeFilter(office_id),
        unread_replies: true,
        unmatched: false,
        sort: "reply_received_on",
        order: "desc",
        page: 1,
        size: SMS_NOTIFICATION_PAGE_SIZE,
      }),
    enabled: active,
    refetchInterval: SMS_NOTIFICATION_POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    retry: 1,
  });

  const notifications = useMemo(() => groupUnreadReplies(query.data?.items ?? []), [query.data]);
  /** Server total of unread replies (may exceed the rows read). */
  const unread_total = query.data?.meta.total ?? 0;

  const invalidate = useCallback(
    () => qc.invalidateQueries({ queryKey: ["sms"] }),
    [qc],
  );

  const markMutation = useMutation({
    mutationFn: (body: { patient_id?: number; office_id?: number }) => markSmsRepliesRead(body),
    onSuccess: invalidate,
  });

  /** Clear one patient's unread replies (all offices — it is their whole thread). */
  const markPatientRead = useCallback(
    (patient_id: number) => markMutation.mutateAsync({ patient_id }),
    [markMutation],
  );

  /** Clear every unread reply the bell is showing (the working office, or everything visible). */
  const markAllRead = useCallback(
    () => markMutation.mutateAsync(office_id != null ? { office_id } : {}),
    [markMutation, office_id],
  );

  return {
    notifications,
    unread_total,
    office_id,
    office_name: office?.name ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    refetch: query.refetch,
    markPatientRead,
    markAllRead,
    isMarking: markMutation.isPending,
  };
}
