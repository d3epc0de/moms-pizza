"use client";

import { useEffect } from "react";
import { supabase, isMock } from "@/lib/supabase";
import { useSubmittedOrdersStore, SubmittedOrder } from "@/lib/store/submittedOrdersStore";
import { useActiveOrdersStore, ActiveOrder } from "@/lib/store/activeOrdersStore";
import { useOrderNumberStore } from "@/lib/store/orderNumberStore";
import { CartItem } from "@/lib/store/cartStore";

interface RemoteDetalle {
  id?: string;
  pedido_id: string;
  producto_id: string;
  name: string;
  quantity: number;
  unit_price: number | string;
  modifiers: any;
  notes?: string | null;
}

interface RemotePedido {
  id: string;
  order_number: number;
  created_at: string;
  completed_at?: string | null;
  service_type: "here" | "to_go";
  payment_status: "paid" | "pending_payment";
  payment_method?: "cash" | "card" | "nequi" | "transfer" | null;
  amount_received?: number | string | null;
  change_given?: number | string | null;
  discount?: number | string | null;
  discount_reason?: string | null;
  status: "pending" | "preparing" | "ready" | "delivered";
  customer_info?: string | null;
  total_amount: number | string;
  waiter_name: string;
  waiter_id?: string | null;
  detalles_pedido?: RemoteDetalle[];
}

function mapRemoteOrder(row: RemotePedido): SubmittedOrder {
  const detalles = Array.isArray(row.detalles_pedido) ? row.detalles_pedido : [];
  const items: CartItem[] = detalles.map((d, idx) => {
    const modifiers = Array.isArray(d.modifiers) ? d.modifiers : [];
    const basePrice = Number(d.unit_price) || 0;
    const quantity = Number(d.quantity) || 1;
    const modsPrice = modifiers.reduce((sum: number, m: any) => sum + (Number(m?.price) || 0), 0);
    return {
      cartId: d.id || `${row.id}-${idx}`,
      productId: d.producto_id,
      name: d.name,
      basePrice,
      quantity,
      modifiers,
      notes: d.notes || "",
      totalPrice: (basePrice + modsPrice) * quantity,
    };
  });

  const totalAmount = Number(row.total_amount) || 0;
  const discount = row.discount !== null && row.discount !== undefined ? Number(row.discount) : undefined;

  return {
    id: row.id,
    orderNumber: Number(row.order_number) || 0,
    serviceType: row.service_type,
    customerInfo: row.customer_info || "",
    items,
    totalAmount,
    paymentStatus: row.payment_status,
    paymentMethod: row.payment_method || undefined,
    amountReceived: row.amount_received !== null && row.amount_received !== undefined ? Number(row.amount_received) : undefined,
    changeGiven: row.change_given !== null && row.change_given !== undefined ? Number(row.change_given) : undefined,
    discount: discount && discount > 0 ? discount : undefined,
    discountReason: row.discount_reason || undefined,
    status: row.status,
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    completedAt: row.completed_at ? new Date(row.completed_at).getTime() : undefined,
    waiterName: row.waiter_name || "",
    waiterId: row.waiter_id || "",
    paidAmount: row.payment_status === "paid" ? Math.max(0, totalAmount - (discount || 0)) : 0,
  };
}

function syncDerivedStores(orders: SubmittedOrder[]) {
  // Keep open/unpaid accounts synced across devices
  const activeOrders: ActiveOrder[] = orders
    .filter((o) => o.status !== "delivered" && o.paymentStatus === "pending_payment")
    .map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      serviceType: o.serviceType,
      customerInfo: o.customerInfo,
      items: o.items,
      totalAmount: o.totalAmount,
      createdAt: o.createdAt,
      waiterName: o.waiterName,
      waiterId: o.waiterId,
    }));

  useActiveOrdersStore.getState().syncFromOrders(activeOrders);

  // Keep order counter ahead of the highest order number created today on any device
  const todayStr = new Date().toDateString();
  const maxToday = orders.reduce((max, o) => {
    if (new Date(o.createdAt).toDateString() === todayStr && o.orderNumber > max) {
      return o.orderNumber;
    }
    return max;
  }, 0);

  if (maxToday > 0) {
    useOrderNumberStore.getState().syncMaxOrderNumber(maxToday);
  }
}

export default function RealtimeOrdersProvider() {
  useEffect(() => {
    if (typeof window === "undefined" || isMock) return;

    let cancelled = false;
    const pendingFetches = new Map<string, ReturnType<typeof setTimeout>>();

    const hydrateAll = async () => {
      try {
        const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const { data, error } = await supabase
          .from("pedidos")
          .select("*, detalles_pedido(*)")
          .gte("created_at", cutoffIso)
          .order("created_at", { ascending: false })
          .limit(300);

        if (error || !data || cancelled) {
          if (error) console.error("[RealtimeSync] Error hydrating pedidos:", error.message);
          return;
        }

        const mapped = (data as RemotePedido[]).map(mapRemoteOrder);
        useSubmittedOrdersStore.getState().hydrateOrders(mapped);
        syncDerivedStores(useSubmittedOrdersStore.getState().orders);
      } catch (e) {
        console.error("[RealtimeSync] Exception hydrating pedidos:", e);
      }
    };

    const fetchAndUpsertSingle = async (pedidoId: string) => {
      try {
        const { data, error } = await supabase
          .from("pedidos")
          .select("*, detalles_pedido(*)")
          .eq("id", pedidoId)
          .single();

        if (error || !data || cancelled) return;

        const mapped = mapRemoteOrder(data as RemotePedido);
        useSubmittedOrdersStore.getState().upsertFromRemote(mapped);
        syncDerivedStores(useSubmittedOrdersStore.getState().orders);

        // Retry briefly if detalles_pedido is still being inserted on a slower mobile connection
        if (mapped.items.length === 0 && Date.now() - mapped.createdAt < 15000) {
          scheduleSingleFetch(pedidoId, 1500);
        }
      } catch (e) {
        console.error("[RealtimeSync] Error fetching pedido:", pedidoId, e);
      }
    };

    const scheduleSingleFetch = (pedidoId: string, delayMs = 350) => {
      const existing = pendingFetches.get(pedidoId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        pendingFetches.delete(pedidoId);
        void fetchAndUpsertSingle(pedidoId);
      }, delayMs);
      pendingFetches.set(pedidoId, timer);
    };

    // 1. Initial load from Supabase
    void hydrateAll();

    // 2. Realtime subscription on pedidos
    const channel = supabase
      .channel("public:pedidos_live_sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pedidos" },
        (payload) => {
          if (payload.eventType === "DELETE") {
            const deletedId = (payload.old as { id?: string })?.id;
            if (deletedId) {
              useSubmittedOrdersStore.getState().deleteFromRemote(deletedId);
              syncDerivedStores(useSubmittedOrdersStore.getState().orders);
            }
            return;
          }

          const row = payload.new as { id?: string };
          if (row?.id) {
            // Brief delay lets detalles_pedido finish inserting on new orders
            scheduleSingleFetch(row.id, payload.eventType === "INSERT" ? 500 : 150);
          }
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          void hydrateAll();
        }
      });

    // 3. Re-sync when tab returns to foreground or network reconnects
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void hydrateAll();
      }
    };
    const onOnline = () => {
      void hydrateAll();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);

    // 4. Lightweight fallback poll in case mobile WebSocket sleeps
    const pollInterval = setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        void hydrateAll();
      }
    }, 15000);

    return () => {
      cancelled = true;
      pendingFetches.forEach((t) => clearTimeout(t));
      pendingFetches.clear();
      clearInterval(pollInterval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      void supabase.removeChannel(channel);
    };
  }, []);

  return null;
}
