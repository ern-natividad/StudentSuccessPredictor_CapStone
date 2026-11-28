import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ModuleShell from "../../../components/Common/ModuleShell";
import { useToast } from "../../../components/Common/useToast";
import ListPagination from "../../../components/Common/ListPagination";
import { useListPagination } from "../../../hooks/useListPagination";
import { useRoleScopedStudents } from "../../../hooks/useRoleScopedStudents";
import { api, isBackendAuthEnabled } from "../../../services/api";
import { downloadStyledExcel } from "../../../utils/exportStyledExcel";
import styles from "../../../styles/Modules.module.css";

const moduleLinks = [
  {
    key: "pre-enrollment",
    label: "Degree Recommendation",
    path: "/modules/pre-enrollment",
  },
  {
    key: "academic-performance",
    label: "Performance Forecasting",
    path: "/modules/academic-performance",
  },
  {
    key: "ai-advising",
    label: "AI Advising",
    path: "/modules/ai-advising",
  },
];

const ACADEMIC_YEARS = ["2026-2027", "2025-2026", "2024-2025", "2023-2024"];
const RISK_OPTIONS = ["All Risk Level", "Low", "Medium", "High", "Critical"];

const buildSummary = (rows = []) => {
  const mae =
    rows.length > 0
      ? Number(
          (
            rows.reduce((sum, row) => sum + Number(row.abs_error || 0), 0) /
            rows.length
          ).toFixed(2),
        )
      : 0;

  return {
    totalStudents: rows.length,
    mae,
    moderateRisk: rows.filter((row) => row.risk_level === "Medium").length,
    highRisk: rows.filter((row) => row.risk_level === "High").length,
    criticalRisk: rows.filter((row) => row.risk_level === "Critical").length,
  };
};

const AcademicPerformanceModule = () => {
  const toast = useToast();
  const { isAdmin, visibleStudents, visibleStudentIds } =
    useRoleScopedStudents();
  const [filters, setFilters] = useState({
    program: "All",
    yearLevel: "All",
    risk: "All",
    academicYear: ACADEMIC_YEARS[0],
  });
  const [search, setSearch] = useState("");
  const [forecasts, setForecasts] = useState([]);
  const [programOptions, setProgramOptions] = useState(["All"]);
  const [yearLevelOptions, setYearLevelOptions] = useState(["All"]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const hasSyncedRef = useRef(false);
  const forecastInputsRef = useRef(null);

  useEffect(() => {
    forecastInputsRef.current = {
      academicYear: filters.academicYear,
      risk: filters.risk,
      search,
      isAdmin,
      visibleStudentIds,
      visibleStudents,
    };
  }, [
    filters.academicYear,
    filters.risk,
    isAdmin,
    search,
    visibleStudentIds,
    visibleStudents,
  ]);

  const loadForecasts = useCallback(async ({ sync = true, showLoader = true } = {}) => {
    const {
      academicYear,
      risk,
      search: searchValue,
      isAdmin: isCurrentUserAdmin,
      visibleStudentIds: currentVisibleStudentIds,
      visibleStudents: currentVisibleStudents,
    } = forecastInputsRef.current || {};

    if (!isBackendAuthEnabled()) {
      setError("Sign in with backend authentication to view academic performance forecasts.");
      setForecasts([]);
      setLoading(false);
      return;
    }

    if (showLoader) setLoading(true);
    else setRefreshing(true);
    setError("");

    try {
      const result = await api.getAcademicPerformanceForecasts({
        academicYear,
        riskLevel: risk === "All" ? "" : risk,
        search: searchValue,
        sync: sync ? "true" : "false",
      });

      const rows = result.forecasts || [];
      const scopedRows = isCurrentUserAdmin
        ? rows
        : rows.filter((row) =>
            currentVisibleStudentIds.has(
              String(row.student_id || "").trim().toLowerCase(),
            ),
          );
      const studentsById = new Map(
        currentVisibleStudents.flatMap((student) => [
          [
            String(student.student_id || "").trim().toLowerCase(),
            student,
          ],
          [String(student.user_id || "").trim().toLowerCase(), student],
        ]),
      );
      const directoryRows = scopedRows.map((row) => {
        const student =
          studentsById.get(
            String(row.student_id || "").trim().toLowerCase(),
          ) ||
          studentsById.get(String(row.user_id || "").trim().toLowerCase());
        return {
          ...row,
          program: student?.program || student?.department || row.program,
        };
      });

      setForecasts(directoryRows);

      setProgramOptions([
        "All",
        ...new Set(directoryRows.map((row) => row.program).filter(Boolean)),
      ]);
      setYearLevelOptions([
        "All",
        ...new Set(directoryRows.map((row) => row.year_level).filter(Boolean)),
      ]);
    } catch (requestError) {
      setError(requestError.message || "Unable to load academic performance forecasts.");
      setForecasts([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const shouldSync = !hasSyncedRef.current;
    if (shouldSync) hasSyncedRef.current = true;
    loadForecasts({ sync: shouldSync });
  }, [
    loadForecasts,
    filters.academicYear,
    filters.risk,
    isAdmin,
    visibleStudentIds,
    visibleStudents,
  ]);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      loadForecasts({ sync: false, showLoader: false });
    }, 300);

    return () => clearTimeout(timeoutId);
  }, [loadForecasts, search, isAdmin, visibleStudentIds, visibleStudents]);

  const filteredStudents = useMemo(() => {
    return forecasts.filter(
      (student) =>
        (filters.program === "All" || student.program === filters.program) &&
        (filters.yearLevel === "All" ||
          student.year_level === filters.yearLevel),
    );
  }, [filters.program, filters.yearLevel, forecasts]);

  const {
    currentPage,
    setCurrentPage,
    pageItems: paginatedStudents,
    totalItems,
    totalPages,
    pageSize,
  } = useListPagination(filteredStudents, {
    pageSize: 10,
    resetKey: `${filters.yearLevel}|${filters.risk}|${filters.program}|${filters.academicYear}|${search}`,
  });

  const displaySummary = useMemo(
    () => buildSummary(filteredStudents),
    [filteredStudents],
  );

  const riskClass = (risk) => {
    switch (risk) {
      case "Low":
        return styles.statusLow;
      case "Medium":
        return styles.statusMedium;
      case "High":
        return styles.statusHigh;
      default:
        return styles.statusCritical;
    }
  };

  const handleRefresh = async () => {
    await loadForecasts({ sync: true, showLoader: false });
    toast.success("Academic performance forecasts refreshed.");
  };

  const handleExport = async () => {
    if (filteredStudents.length === 0) {
      toast.error("No records available to export.");
      return;
    }

    try {
      await downloadStyledExcel({
        fileName: `academic-performance-${filters.academicYear}.xlsx`,
        sheetName: "Forecast",
        title: "Academic Performance Forecast Report",
        subtitle: "WMSU HAWKS · Student Success Predictor",
        meta: [
          { label: "Academic Year", value: filters.academicYear },
          {
            label: "Risk Filter",
            value: filters.riskLevel || "All",
          },
          { label: "Students", value: String(filteredStudents.length) },
        ],
        columns: [
          { header: "Student ID", width: 16 },
          { header: "Name", width: 26 },
          { header: "Program", width: 18 },
          { header: "Year Level", width: 12, align: "center" },
          { header: "Actual GWA", width: 12, align: "center" },
          { header: "Predicted GWA", width: 14, align: "center" },
          { header: "Abs. Error", width: 11, align: "center" },
          { header: "Error Rate (%)", width: 13, align: "center" },
          { header: "Risk Level", width: 12, align: "center" },
          { header: "Recommendation", width: 32, wrap: true },
        ],
        rows: filteredStudents.map((student) => [
          student.student_id,
          student.full_name,
          student.program,
          student.year_level,
          Number(student.current_gpa).toFixed(2),
          Number(student.predicted_gpa).toFixed(2),
          Number(student.abs_error || 0).toFixed(2),
          Number(student.percent_error || 0).toFixed(1),
          student.risk_level,
          student.recommendation,
        ]),
      });
      toast.success("Performance forecast exported as Excel.");
    } catch (exportError) {
      console.error(exportError);
      toast.error("Unable to export performance forecast.");
    }
  };

  return (
    <ModuleShell
      title="Academic Performance Forecasting and Early Warning Module"
      description="Predict student academic performance, monitor model accuracy, and identify learners requiring intervention."
      activeKey="academic-performance"
      menuItems={moduleLinks}
    >
      <div className={styles.metricGrid}>
        <div className={styles.metricCard}>
          <div className={styles.metricLabel}>Total Students</div>
          <div className={styles.metricValue}>{displaySummary.totalStudents}</div>
          <div className={styles.metricSubtext}>
            {isAdmin ? "Active student cohort" : "Assigned student cohort"}
          </div>
        </div>
        <div className={styles.metricCard}>
          <div className={styles.metricLabel}>Prediction MAE</div>
          <div className={styles.metricValue}>{Number(displaySummary.mae || 0).toFixed(2)}</div>
          <div className={styles.metricSubtext}>Mean Absolute Error (GWA)</div>
        </div>
        <div className={styles.metricCard}>
          <div className={styles.metricLabel}>Predicted Moderate Risk</div>
          <div className={styles.metricValue}>{displaySummary.moderateRisk}</div>
          <div className={styles.metricSubtext}>Monitor progress closely</div>
        </div>
        <div className={styles.metricCard}>
          <div className={styles.metricLabel}>Predicted High Risk</div>
          <div className={styles.metricValue}>{displaySummary.highRisk}</div>
          <div className={styles.metricSubtext}>Intervention required</div>
        </div>
        <div className={styles.metricCard}>
          <div className={styles.metricLabel}>Predicted Critical Risk</div>
          <div className={styles.metricValue}>{displaySummary.criticalRisk}</div>
          <div className={styles.metricSubtext}>Immediate intervention required</div>
        </div>
      </div>

      <div className={styles.moduleCard}>
        <div className={styles.moduleTitleSmall}>
          Student Prediction & Error Analysis
        </div>
        <div className={styles.performanceToolbar}>
          <div className={styles.performanceFilters}>
            <input
              type="search"
              className={styles.formInput}
              placeholder="Search student, ID, or program"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <select
              className={styles.formSelect}
              value={filters.program}
              onChange={(event) =>
                setFilters((prev) => ({ ...prev, program: event.target.value }))
              }
            >
              {programOptions.map((option) => (
                <option key={option} value={option}>
                  {option === "All" ? "All Programs" : option}
                </option>
              ))}
            </select>
            <select
              className={styles.formSelect}
              value={filters.yearLevel}
              onChange={(event) =>
                setFilters((prev) => ({ ...prev, yearLevel: event.target.value }))
              }
            >
              {yearLevelOptions.map((option) => (
                <option key={option} value={option}>
                  {option === "All" ? "All Year Levels" : option}
                </option>
              ))}
            </select>
            <select
              className={styles.formSelect}
              value={filters.risk}
              onChange={(event) =>
                setFilters((prev) => ({ ...prev, risk: event.target.value }))
              }
            >
              {RISK_OPTIONS.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
            <select
              className={styles.formSelect}
              value={filters.academicYear}
              onChange={(event) =>
                setFilters((prev) => ({
                  ...prev,
                  academicYear: event.target.value,
                }))
              }
            >
              {ACADEMIC_YEARS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.performanceActions}>
            <button
              type="button"
              className={styles.performanceIconButton}
              onClick={handleRefresh}
              disabled={refreshing}
              title="Refresh data"
              aria-label="Refresh data"
            >
              <i
                className={`fas fa-arrows-rotate${refreshing ? " fa-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              className={styles.performanceIconButton}
              onClick={handleExport}
              title="Export to Excel"
              aria-label="Export to Excel"
            >
              <i className="fas fa-file-export" aria-hidden="true" />
            </button>
          </div>
        </div>

        {error && <div className={styles.placeholderChart}>{error}</div>}

        <div className={styles.performanceTableWrapper}>
          {loading ? (
            <div className={styles.placeholderChart}>Loading performance forecasts…</div>
          ) : filteredStudents.length === 0 ? (
            <div className={styles.placeholderChart}>
              <div>No student prediction records are available yet.</div>
            </div>
          ) : (
            <table className={styles.performanceTable}>
              <thead>
                <tr>
                  <th>Student ID</th>
                  <th>Name</th>
                  <th>Program</th>
                  <th>Year Level</th>
                  <th>Actual GWA</th>
                  <th>Predicted GWA</th>
                  <th>Abs. Error</th>
                  <th>Error Rate</th>
                  <th>Risk Level</th>
                  <th>Recommendation</th>
                </tr>
              </thead>
              <tbody>
                {paginatedStudents.map((student) => (
                  <tr key={`${student.student_id}-${student.prediction_id || student.academic_year}`}>
                    <td>{student.student_id}</td>
                    <td className={styles.studentNameCell}>{student.full_name}</td>
                    <td>{student.program}</td>
                    <td className={styles.numericCell}>{student.year_level}</td>
                    <td className={styles.numericCell}>
                      {Number(student.current_gpa).toFixed(2)}
                    </td>
                    <td className={styles.numericCell}>
                      {Number(student.predicted_gpa).toFixed(2)}
                    </td>
                    <td className={styles.numericCell}>
                      {Number(student.abs_error || 0).toFixed(2)}
                    </td>
                    <td className={styles.numericCell}>
                      {Number(student.percent_error || 0).toFixed(1)}%
                    </td>
                    <td className={styles.numericCell}>
                      <span
                        className={`${styles.statusChip} ${riskClass(
                          student.risk_level,
                        )}`}
                      >
                        {student.risk_level}
                      </span>
                    </td>
                    <td className={styles.recommendationCell}>
                      {student.recommendation}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ListPagination
            currentPage={currentPage}
            totalPages={totalPages}
            totalItems={totalItems}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            itemLabel="students"
          />
        </div>
      </div>
    </ModuleShell>
  );
};

export default AcademicPerformanceModule;
