import { useState, useEffect, useCallback } from "react";
import { API } from "@/lib/api/client";
import { notify } from "@/lib/notify";


let globalNotifications: any[] = [];
let globalUnreadCount = 0;
let globalIsLoading = false;
let globalTotalPages = 1;
let globalCurrentPage = 1;
const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((l) => l());
}

/** Ovozi/toast'i ALLAQACHON ko'rsatilgan bildirishnomalar id'si.
 *  Ilgari "yangimi?" savoliga o'qilmaganlar SONI bo'yicha javob berilardi —
 *  ikkita sinxronizatsiya (masalan "reconnected" + 30 soniyalik polling) bir
 *  vaqtda ishga tushsa, ikkalasi ham eski sonni o'qib, BIR XIL bildirishnoma
 *  uchun ikkita bir xil toast + ovoz chiqarardi. Endi qaror id bo'yicha
 *  qabul qilinadi — bir bildirishnoma faqat bir marta e'lon qilinadi. */
const announcedIds = new Set<string>();
const ANNOUNCED_LIMIT = 500;

function rememberAnnounced(ids: string[]) {
  for (const id of ids) announcedIds.add(id);
  // Xotira cheksiz o'smasin — eng eskilarini tashlab yuboramiz.
  if (announcedIds.size > ANNOUNCED_LIMIT) {
    const excess = announcedIds.size - ANNOUNCED_LIMIT;
    let i = 0;
    for (const id of announcedIds) {
      if (i++ >= excess) break;
      announcedIds.delete(id);
    }
  }
}

/** Serverdagi holat bilan sinxronlaydi. Socket uzilib turgan paytda kelgan
 *  bildirishnomalarni qoplash uchun ishlatiladi (qayta ulanishda va zaxira
 *  polling'da). Yangi o'qilmagan bildirishnoma paydo bo'lgan bo'lsa —
 *  xuddi real-vaqt kelgandek ovoz + toast ko'rsatadi. */
let syncInFlight: Promise<void> | null = null;

async function syncFromServer(alertOnNew: boolean): Promise<void> {
  // Bir vaqtda faqat bitta sinxronizatsiya — parallel ikkitasi dubl toast berardi.
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    try {
      const [{ count }, data] = await Promise.all([
        API.unreadNotificationCount(),
        API.notifications(1, 20),
      ]);
      globalUnreadCount = count;
      // Foydalanuvchi 2+-sahifani ko'rayotgan bo'lsa, ro'yxatini buzmaymiz —
      // faqat badge yangilanadi.
      if (globalCurrentPage === 1) {
        globalNotifications = data.items;
        globalTotalPages = data.totalPages;
      }

      const unseen = (data.items as any[]).filter(
        (n) => !n.isRead && !announcedIds.has(n.id),
      );
      rememberAnnounced((data.items as any[]).map((n) => n.id));

      if (alertOnNew && unseen.length > 0) {
        notify.info(
          unseen.length === 1
            ? unseen[0].message
            : `${unseen.length} ta yangi bildirishnoma keldi`,
        );
      }
      notifyListeners();
    } catch (err) {
      console.error("Failed to sync notifications", err);
    } finally {
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}

const globalNotificationHandler = (event: string, data: any) => {
  if (event === "notification") {
    // Bir xil bildirishnoma ikki marta e'lon qilinmasin (socket + sinxronizatsiya)
    const exists = globalNotifications.some((n) => n.id === data.id);
    if (!exists && !announcedIds.has(data.id)) {
      globalNotifications = [data, ...globalNotifications];
      globalUnreadCount += 1;
      rememberAnnounced([data.id]);
      notify.info(data.message);
      notifyListeners();
    }
  }
  // Socket qayta ulandi — uzilish davomida o'tkazib yuborilganlarni qoplaymiz
  if (event === "reconnected") {
    void syncFromServer(true);
  }
};

// ZAXIRA MEXANIZM: socket qandaydir sabab bilan uzilib turgan bo'lsa ham,
// bildirishnomalar 30 soniyada bir REST orqali kelib turadi (ovoz bilan).
// Socket tirik payt hech narsa qilmaydi — ortiqcha yuk yo'q.
let fallbackPollStarted = false;
function startFallbackPolling() {
  if (fallbackPollStarted || typeof window === "undefined") return;
  fallbackPollStarted = true;
  setInterval(() => {
    if (!API.isSocketConnected()) {
      void syncFromServer(true);
    }
  }, 30_000);
}

export function useNotifications() {
  const [state, setState] = useState({
    notifications: globalNotifications,
    unreadCount: globalUnreadCount,
    isLoading: globalIsLoading,
    totalPages: globalTotalPages,
    currentPage: globalCurrentPage,
  });

  useEffect(() => {
    const handleChange = () => {
      setState({
        notifications: globalNotifications,
        unreadCount: globalUnreadCount,
        isLoading: globalIsLoading,
        totalPages: globalTotalPages,
        currentPage: globalCurrentPage,
      });
    };
    listeners.add(handleChange);
    return () => {
      listeners.delete(handleChange);
    };
  }, []);

  const fetchNotifications = useCallback(async (page: number = 1, limit: number = 20) => {
    globalIsLoading = true;
    notifyListeners();
    try {
      const data = await API.notifications(page, limit);
      globalNotifications = data.items;
      globalTotalPages = data.totalPages;
      globalCurrentPage = data.page;
      // Foydalanuvchi bularni ro'yxatda ko'rdi — keyinroq "yangi" deb
      // qaytadan ovoz chiqarilmasin.
      rememberAnnounced((data.items as any[]).map((n) => n.id));
    } catch (err) {
      console.error("Failed to fetch notifications", err);
    } finally {
      globalIsLoading = false;
      notifyListeners();
    }
  }, []);

  // Badge/bell doim serverdagi HAQIQIY (barcha sahifalar bo'yicha) o'qilmagan sonini
  // ko'rsatishi kerak — sahifalangan ro'yxatning bitta sahifasidan hisoblash noto'g'ri
  // bo'lib qolardi (masalan 2-sahifaga o'tilganda badge yolg'on pasayib ketardi).
  const fetchUnreadCount = useCallback(async () => {
    try {
      const { count } = await API.unreadNotificationCount();
      globalUnreadCount = count;
      notifyListeners();
    } catch (err) {
      console.error("Failed to fetch unread notification count", err);
    }
  }, []);

  useEffect(() => {
    // Only fetch if empty or on mount once - actually fetchNotifications is called by components
    // and we also have a sync mechanism
    if (globalNotifications.length === 0 && !globalIsLoading) {
      fetchNotifications();
    }
    fetchUnreadCount();
  }, [fetchNotifications, fetchUnreadCount]);

  // Subscribe to real-time notifications globally once
  useEffect(() => {
    API.initSocket(globalNotificationHandler);
    startFallbackPolling();
    // Note: We don't return the cleanup here because we want this dedicated 
    // global handler to persist throughout the app lifecycle.
    // API.initSocket uses a Set, so adding the same reference multiple times is safe.
  }, []);

  const markRead = async (id: string) => {
    try {
      await API.markNotificationRead(id);
      globalNotifications = globalNotifications.map((n) =>
        n.id === id ? { ...n, isRead: true } : n
      );
      globalUnreadCount = Math.max(0, globalUnreadCount - 1);
      notifyListeners();
    } catch (err) {
      console.error("Failed to mark notification as read", err);
    }
  };

  const markAllRead = async () => {
    try {
      await API.markAllNotificationsRead();
      globalNotifications = globalNotifications.map((n) => ({ ...n, isRead: true }));
      globalUnreadCount = 0;
      notifyListeners();
    } catch (err) {
      console.error("Failed to mark all as read", err);
    }
  };

  return {
    notifications: state.notifications,
    unreadCount: state.unreadCount,
    isLoading: state.isLoading,
    totalPages: state.totalPages,
    currentPage: state.currentPage,
    fetchNotifications,
    markRead,
    markAllRead,
  };
}
