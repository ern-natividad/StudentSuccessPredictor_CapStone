import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
} from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { getUserDirectory } from "../services/userDirectory";
import {
  filterStudentsForAssignments,
  parseAssignedSections,
} from "../utils/adviserAssignmentUtils";
import { fetchEarlyAlerts, scopeEarlyAlerts } from "../utils/earlyAlertsUtils";
import {
  api,
  getDashboardDataInvalidatedEvent,
  invalidateStudentPredictionCache,
  isBackendAuthEnabled,
} from "../services/api";
import { supabase } from "../lib/supabaseClient";
import { DashboardContext } from "./DashboardContextValue";

const getViewedAlertsKey = (userId) =>
  `hawkpredict-viewed-alerts:${userId || "guest"}`;

const loadViewedAlertIds = (userId) => {
  try {
    const stored = localStorage.getItem(getViewedAlertsKey(userId));
    return new Set(JSON.parse(stored || "[]"));
  } catch {
    return new Set();
  }
};

const saveViewedAlertIds = (userId, viewedIds) => {
  if (!userId) return;
  localStorage.setItem(
    getViewedAlertsKey(userId),
    JSON.stringify([...viewedIds]),
  );
};

const normalizeRiskLevel = (riskLevel) => {
  const normalized = String(riskLevel || "")
    .trim()
    .toLowerCase();
  const riskLevels = {
    low: "Low",
    medium: "Medium",
    high: "High",
    critical: "Critical",
  };

  return riskLevels[normalized] || "Not available";
};

export const DashboardProvider = ({ children }) => {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const defaultTab = user?.role === "student" ? "prediction" : "dashboard";
  const currentPage = searchParams.get("tab") || defaultTab;
  const currentUserId = user?.id;
  const currentUserIsAuthenticated = user?.isAuthenticated;
  const currentUserRole = user?.role;

  const [directoryStudents, setDirectoryStudents] = useState([]);
  const [sections, setSections] = useState([]);
  const [directoryStaffMembers, setDirectoryStaffMembers] = useState([]);
  const [directoryOwnerId, setDirectoryOwnerId] = useState(null);
  const students = useMemo(
    () => (directoryOwnerId === currentUserId ? directoryStudents : []),
    [currentUserId, directoryOwnerId, directoryStudents],
  );
  const staffMembers = useMemo(
    () =>
      directoryOwnerId === currentUserId ? directoryStaffMembers : [],
    [currentUserId, directoryOwnerId, directoryStaffMembers],
  );
  const [earlyAlertData, setEarlyAlertData] = useState({
    ownerId: null,
    records: [],
  });
  const [alertsError, setAlertsError] = useState("");
  const [adminNotifications, setAdminNotifications] = useState([]);
  const [viewedAlertIdsByUserId, setViewedAlertIdsByUserId] = useState({});
  const viewedAlertIds = useMemo(() => {
    if (!currentUserId) return new Set();
    return (
      viewedAlertIdsByUserId[currentUserId] ||
      loadViewedAlertIds(currentUserId)
    );
  }, [currentUserId, viewedAlertIdsByUserId]);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const alertsRequestRef = useRef(null);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [directoryRefreshVersion, setDirectoryRefreshVersion] = useState(0);

  const refreshStudentDirectory = useCallback(() => {
    setDirectoryRefreshVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    if (!user?.isAuthenticated) return undefined;

    let isMounted = true;

    const loadRoleAccounts = async () => {
      try {
        setDirectoryLoading(true);
        setDirectoryError("");
        const accounts = await getUserDirectory({
          includeAdviserAssignments: ["admin", "staff"].includes(user?.role),
        });

        const normalizedStudents = accounts
          .filter((account) => String(account.role).toLowerCase() === "student")
          .map((account, index) => {
            // Supabase returns a one-to-many relation as an array. There is one
            // student_info row per student account, so use its first record.
            const studentInfo = Array.isArray(account.student_info)
              ? account.student_info[0]
              : account.student_info;

            return {
              // Keep the users-table UUID for API calls that require user_id,
              // but display the official ID stored in student_info.student_id.
              user_id: account.id,
              student_id:
                studentInfo?.student_id || account.id || `student-${index + 1}`,
              full_name:
                account.full_name ||
                account.email?.split("@")[0] ||
                `Student ${index + 1}`,
              year_level:
                studentInfo?.year_level ??
                account.year_level ??
                account.year ??
                "N/A",
              yearLevel:
                studentInfo?.year_level ??
                account.year_level ??
                account.year ??
                "N/A",
              current_gpa: Number(account.current_gpa ?? 0),
              predicted_gpa: Number(account.predicted_gpa ?? 0),
              confidence_score: Number(account.confidence_score ?? 0),
              risk_level: normalizeRiskLevel(
                studentInfo?.risk_level || account.risk_level,
              ),
              assignedSectionId:
                account.assignedSectionId || studentInfo?.section || null,
              section: studentInfo?.section || null,
              assignedStaffId: account.assignedStaffId || null,
              department: studentInfo?.department || null,
              program: studentInfo?.program || null,
              school_year: studentInfo?.school_year || null,
              schoolYear: studentInfo?.school_year || null,
              email: account.email || "",
              account_locked: Boolean(account.account_locked),
              created_at: account.created_at,
            };
          });

        const normalizedStaffMembers = accounts
          .filter((account) => String(account.role).toLowerCase() === "staff")
          .map((account, index) => ({
            id: account.id || `staff-${index + 1}`,
            full_name:
              account.full_name ||
              account.email?.split("@")[0] ||
              `Staff ${index + 1}`,
            email: account.email || "",
            role: "staff",
            title: account.title || "Academic Adviser",
            assignedSection: account.adviser_info?.assigned_section || null,
            assignedSections: parseAssignedSections(
              account.adviser_info?.assigned_section,
            ),
            assignedYearLevel: account.adviser_info?.year_level || "N/A",
            assignedProgram: account.adviser_info?.program || null,
            adviserAssignments: account.adviser_assignments || [],
            account_locked: Boolean(account.account_locked),
            created_at: account.created_at,
          }));

        if (!isMounted) {
          return;
        }

        setDirectoryStudents(normalizedStudents);
        setDirectoryStaffMembers(normalizedStaffMembers);
        setDirectoryOwnerId(user.id);
      } catch (error) {
        console.error("Failed to load role-based dashboard accounts:", error);
        if (isMounted) {
          setDirectoryStudents([]);
          setDirectoryStaffMembers([]);
          setDirectoryOwnerId(user.id);
          setDirectoryError("Unable to load the user directory from Supabase.");
        }
      } finally {
        if (isMounted) setDirectoryLoading(false);
      }
    };

    loadRoleAccounts();

    return () => {
      isMounted = false;
    };
  }, [directoryRefreshVersion, user?.id, user?.role, user?.isAuthenticated]);

  const [notificationsPanelOpen, setNotificationsPanelOpen] = useState(false);
  const [studentFilter, setStudentFilter] = useState("");
  const [riskFilter, setRiskFilter] = useState("");

  const showPage = useCallback(
    (pageId) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", pageId);
        return next;
      });
    },
    [setSearchParams],
  );

  const refreshAdminNotifications = useCallback(async () => {
    if (
      !isBackendAuthEnabled() ||
      !user?.isAuthenticated ||
      user?.role !== "admin"
    ) {
      setAdminNotifications([]);
      return;
    }

    try {
      const result = await api.getAdminAlertNotifications(false);
      setAdminNotifications(result.notifications || []);
    } catch (error) {
      console.error("Failed to load admin notifications:", error);
      setAdminNotifications([]);
    }
  }, [user?.isAuthenticated, user?.role]);

  const toggleNotificationsPanel = useCallback(() => {
    setNotificationsPanelOpen((prev) => {
      const opening = !prev;
      if (opening && user?.role === "admin") {
        void refreshAdminNotifications();
      }
      return opening;
    });
  }, [refreshAdminNotifications, user?.role]);

  const closeNotificationsPanel = useCallback(() => {
    setNotificationsPanelOpen(false);
  }, []);

  const updateStudentFilter = useCallback((filter) => {
    setStudentFilter(filter);
  }, []);

  const updateRiskFilter = useCallback((filter) => {
    setRiskFilter(filter);
  }, []);

  const getFilteredStudents = useCallback(() => {
    let filtered = students;

    if (riskFilter) {
      filtered = filtered.filter((s) => s.risk_level === riskFilter);
    }

    if (studentFilter) {
      const q = studentFilter.toLowerCase();
      filtered = filtered.filter(
        (s) =>
          s.full_name.toLowerCase().includes(q) ||
          String(s.student_id || "")
            .toLowerCase()
            .includes(q),
      );
    }

    return filtered;
  }, [students, studentFilter, riskFilter]);

  const getSectionById = useCallback(
    (sectionId) => sections.find((section) => section.id === sectionId) || null,
    [sections],
  );

  const getStaffById = useCallback(
    (staffId) => staffMembers.find((staff) => staff.id === staffId) || null,
    [staffMembers],
  );

  const getStudentsForStaff = useCallback(
    (staffIdentifier) => {
      const staff = staffMembers.find(
        (member) =>
          member.id === staffIdentifier ||
          member.email?.toLowerCase() ===
            String(staffIdentifier || "").toLowerCase(),
      );

      if (!staff) return [];

      return filterStudentsForAssignments(
        students,
        staff.adviserAssignments || [],
      );
    },
    [students, staffMembers],
  );

  const refreshEarlyAlerts = useCallback(() => {
    if (
      !currentUserIsAuthenticated ||
      currentUserRole === "student" ||
      !currentUserId
    ) {
      setAdminNotifications([]);
      return Promise.resolve();
    }

    if (
      currentUserId &&
      alertsRequestRef.current?.userId === currentUserId &&
      alertsRequestRef.current.promise
    ) {
      return alertsRequestRef.current.promise;
    }

    const requestState = { userId: currentUserId, promise: null };
    const request = Promise.resolve().then(async () => {
      try {
        setAlertsLoading(true);
        setAlertsError("");
        const fetchedAlerts = await fetchEarlyAlerts();
        setEarlyAlertData({ ownerId: currentUserId, records: fetchedAlerts });
      } catch (error) {
        console.error("Failed to load dashboard alerts:", error);
        setAlertsError(error.message || "Unable to load alerts.");
      }

      if (currentUserRole === "admin" && isBackendAuthEnabled()) {
        try {
          const result = await api.getAdminAlertNotifications(false);
          setAdminNotifications(result.notifications || []);
        } catch (error) {
          console.error("Failed to load admin notifications:", error);
          setAdminNotifications([]);
        }
      } else {
        setAdminNotifications([]);
      }
    }).finally(() => {
      if (alertsRequestRef.current === requestState) {
        setAlertsLoading(false);
        alertsRequestRef.current = null;
      }
    });

    requestState.promise = request;
    alertsRequestRef.current = requestState;
    return request;
  }, [currentUserId, currentUserIsAuthenticated, currentUserRole]);

  useEffect(() => {
    void Promise.resolve().then(refreshEarlyAlerts);
    if (!currentUserIsAuthenticated || currentUserRole === "student") {
      return undefined;
    }

    const refreshForStudentChange = () => {
      invalidateStudentPredictionCache();
    };
    const subscription = supabase
      .channel("public:dashboard_student_alerts")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "student_info" },
        refreshForStudentChange,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "student_grades" },
        refreshForStudentChange,
      )
      .subscribe();

    return () => {
      supabase.removeChannel(subscription);
    };
  }, [
    currentUserIsAuthenticated,
    currentUserRole,
    refreshEarlyAlerts,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const handleDashboardDataInvalidated = () => {
      void refreshEarlyAlerts();
    };
    window.addEventListener(
      getDashboardDataInvalidatedEvent(),
      handleDashboardDataInvalidated,
    );
    return () =>
      window.removeEventListener(
        getDashboardDataInvalidatedEvent(),
        handleDashboardDataInvalidated,
      );
  }, [refreshEarlyAlerts]);

  // Keep admin bell in sync when staff escalate from another session.
  useEffect(() => {
    if (
      !currentUserIsAuthenticated ||
      currentUserRole !== "admin" ||
      !isBackendAuthEnabled()
    ) {
      return undefined;
    }

    const intervalId = setInterval(() => {
      void refreshAdminNotifications();
    }, 12000);

    return () => clearInterval(intervalId);
  }, [currentUserIsAuthenticated, currentUserRole, refreshAdminNotifications]);

  const currentUserEmail = user?.email;
  const earlyAlerts = useMemo(() => {
    if (earlyAlertData.ownerId !== currentUserId) return [];
    return scopeEarlyAlerts({
      alerts: earlyAlertData.records,
      role: currentUserRole,
      userId: currentUserId,
      userEmail: currentUserEmail,
      students,
      staffMembers,
      getStudentsForStaff,
    });
  }, [
    earlyAlertData,
    getStudentsForStaff,
    staffMembers,
    students,
    currentUserEmail,
    currentUserId,
    currentUserRole,
  ]);
  const alerts = earlyAlerts;

  const unreadAdminNotificationCount = useMemo(
    () => adminNotifications.filter((item) => !item.is_read).length,
    [adminNotifications],
  );

  const unreadAlerts = useMemo(
    () => earlyAlerts.filter((alert) => !viewedAlertIds.has(alert.id)),
    [earlyAlerts, viewedAlertIds],
  );

  const unreadAlertCount =
    user?.role === "admin"
      ? unreadAdminNotificationCount + unreadAlerts.length
      : unreadAlerts.length;

  const markNotificationsAsViewed = useCallback(() => {
    if (earlyAlerts.length > 0 && currentUserId) {
      setViewedAlertIdsByUserId((previousByUserId) => {
        const next = new Set(
          previousByUserId[currentUserId] ||
            loadViewedAlertIds(currentUserId),
        );
        earlyAlerts.forEach((alert) => {
          if (alert.id) next.add(alert.id);
        });
        saveViewedAlertIds(currentUserId, next);
        return { ...previousByUserId, [currentUserId]: next };
      });
    }

    if (currentUserRole === "admin" && isBackendAuthEnabled()) {
      void api
        .markAdminAlertNotificationsRead({ all: true })
        .then(() => refreshAdminNotifications())
        .catch((error) => {
          console.error("Failed to mark admin notifications read:", error);
        });
    }
  }, [currentUserId, currentUserRole, earlyAlerts, refreshAdminNotifications]);

  useEffect(() => {
    if (currentPage !== "alerts") return undefined;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) markNotificationsAsViewed();
    });
    return () => {
      active = false;
    };
  }, [currentPage, markNotificationsAsViewed]);

  const updateStudentGradeRecord = useCallback(
    (studentId, gradeRecords) => {
      setDirectoryStudents((prevStudents) =>
        prevStudents.map((student) =>
          student.student_id === studentId
            ? { ...student, grade_records: gradeRecords }
            : student,
        ),
      );
    },
    [setDirectoryStudents],
  );

  const updateStudentInfoRecord = useCallback((studentId, infoUpdates) => {
    setDirectoryStudents((prevStudents) =>
      prevStudents.map((student) =>
        student.student_id === studentId
          ? {
              ...student,
              student_id: infoUpdates.student_id ?? student.student_id,
              year_level: infoUpdates.year_level ?? student.year_level,
              yearLevel: infoUpdates.year_level ?? student.yearLevel,
              department: infoUpdates.department ?? student.department,
              program: infoUpdates.program ?? student.program,
              school_year: infoUpdates.school_year ?? student.school_year,
              schoolYear: infoUpdates.school_year ?? student.schoolYear,
              section: infoUpdates.section ?? student.section,
              assignedSectionId:
                infoUpdates.section ?? student.assignedSectionId,
              risk_level: infoUpdates.risk_level ?? student.risk_level,
            }
          : student,
      ),
    );
  }, []);

  const updateStudentSectionAssignment = useCallback(
    (studentId, sectionId) => {
      setDirectoryStudents((prevStudents) =>
        prevStudents.map((student) => {
          if (student.student_id !== studentId) return student;

          const section = sections.find(
            (sectionItem) => sectionItem.id === sectionId,
          );
          return {
            ...student,
            assignedSectionId: sectionId,
            assignedStaffId: section?.adviserId || student.assignedStaffId,
          };
        }),
      );
    },
    [setDirectoryStudents, sections],
  );

  const updateSectionAdviser = useCallback(
    (sectionId, staffId) => {
      setSections((prevSections) =>
        prevSections.map((section) =>
          section.id === sectionId
            ? { ...section, adviserId: staffId }
            : section,
        ),
      );
    },
    [setSections],
  );

  const updateStaffRole = useCallback(
    (staffId, newRole) => {
      setDirectoryStaffMembers((prevStaff) =>
        prevStaff.map((staff) =>
          staff.id === staffId
            ? {
                ...staff,
                title:
                  newRole === "Adviser"
                    ? "Academic Adviser"
                    : "Subject Teacher",
              }
            : staff,
        ),
      );
    },
    [setDirectoryStaffMembers],
  );

  const updateAdviserInfoRecord = useCallback((staffId, infoUpdates) => {
    setDirectoryStaffMembers((prevStaff) =>
      prevStaff.map((staff) =>
        staff.id === staffId
          ? {
              ...staff,
              assignedSection:
                infoUpdates.assigned_section ?? staff.assignedSection,
              assignedSections: parseAssignedSections(
                infoUpdates.assigned_section ?? staff.assignedSection,
              ),
              assignedYearLevel:
                infoUpdates.year_level ?? staff.assignedYearLevel,
              assignedProgram: infoUpdates.program ?? staff.assignedProgram,
            }
          : staff,
      ),
    );
  }, []);

  const addStaffMember = useCallback(
    (name, role, sectionId) => {
      const newStaffId = `staff-${Date.now()}`;
      const newStaff = {
        id: newStaffId,
        full_name: name,
        email: `${name.toLowerCase().replace(/\s+/g, ".")}@wmsu.edu.ph`,
        role: "staff",
        title: role === "Adviser" ? "Academic Adviser" : "Subject Teacher",
      };

      setDirectoryStaffMembers((prevStaff) => [...prevStaff, newStaff]);

      if (sectionId && role === "Adviser") {
        setSections((prevSections) =>
          prevSections.map((section) =>
            section.id === sectionId
              ? { ...section, adviserId: newStaffId }
              : section,
          ),
        );
      }
    },
    [setDirectoryStaffMembers, setSections],
  );

  const value = {
    currentPage,
    showPage,
    students,
    sections,
    staffMembers,
    alerts,
    adminNotifications,
    unreadAlertCount,
    alertsLoading,
    alertsError,
    refreshEarlyAlerts,
    directoryLoading,
    directoryError,
    refreshStudentDirectory,
    notificationsPanelOpen,
    toggleNotificationsPanel,
    closeNotificationsPanel,
    markNotificationsAsViewed,
    refreshAdminNotifications,
    studentFilter,
    updateStudentFilter,
    riskFilter,
    updateRiskFilter,
    getFilteredStudents,
    getSectionById,
    getStaffById,
    getStudentsForStaff,
    updateStudentGradeRecord,
    updateStudentInfoRecord,
    updateStudentSectionAssignment,
    updateSectionAdviser,
    updateStaffRole,
    updateAdviserInfoRecord,
    addStaffMember,
  };

  return (
    <DashboardContext.Provider value={value}>
      {children}
    </DashboardContext.Provider>
  );
};
