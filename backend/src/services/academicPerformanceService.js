import { supabase } from "../config/supabaseClient.js";
import {
  buildPerformanceRecommendation,
  buildPredictionFromGrades,
} from "../utils/predictionEngine.js";
import { getResolvedStudentUserIds } from "./studentRiskService.js";

const DEFAULT_ACADEMIC_YEAR = "2026-2027";
const FORECAST_VIEW = "vw_academic_performance_forecasting";

const upsertPerformancePrediction = async ({
  studentId,
  academicYear,
  currentGpa,
  predictedGpa,
  riskLevel,
  recommendation,
}) => {
  const payload = {
    student_id: studentId,
    academic_year: academicYear,
    current_gpa: currentGpa,
    predicted_gpa: predictedGpa,
    risk_level: riskLevel,
    recommendation,
    updated_at: new Date().toISOString(),
  };

  const { data: existingRows, error: existingError } = await supabase
    .from("academic_performance_predictions")
    .select("id")
    .eq("student_id", studentId)
    .order("updated_at", { ascending: false });

  if (existingError) throw existingError;

  const [primary, ...duplicates] = existingRows || [];

  if (duplicates.length > 0) {
    const { error: deleteError } = await supabase
      .from("academic_performance_predictions")
      .delete()
      .in(
        "id",
        duplicates.map((row) => row.id),
      );
    if (deleteError) throw deleteError;
  }

  if (primary?.id) {
    const { error } = await supabase
      .from("academic_performance_predictions")
      .update(payload)
      .eq("id", primary.id);
    if (error) throw error;
    return { studentId, action: "updated" };
  }

  const { error } = await supabase
    .from("academic_performance_predictions")
    .insert(payload);
  if (error) throw error;
  return { studentId, action: "created" };
};

const deduplicatePerformancePredictions = async () => {
  const { data: rows, error } = await supabase
    .from("academic_performance_predictions")
    .select("id, student_id, updated_at")
    .order("updated_at", { ascending: false });

  if (error) throw error;
  if (!rows?.length) return { removed: 0 };

  const seenStudents = new Set();
  const duplicateIds = [];

  for (const row of rows) {
    if (!row.student_id) continue;
    if (seenStudents.has(row.student_id)) {
      duplicateIds.push(row.id);
      continue;
    }
    seenStudents.add(row.student_id);
  }

  if (duplicateIds.length === 0) return { removed: 0 };

  const { error: deleteError } = await supabase
    .from("academic_performance_predictions")
    .delete()
    .in("id", duplicateIds);

  if (deleteError) throw deleteError;
  return { removed: duplicateIds.length };
};

export const syncAcademicPerformanceRecords = async (
  academicYear = DEFAULT_ACADEMIC_YEAR,
) => {
  await deduplicatePerformancePredictions();

  const { data: studentRows, error: studentError } = await supabase
    .from("student_info")
    .select("student_id, user_id");

  if (studentError) throw studentError;

  const results = {
    synced: 0,
    skipped: 0,
    academicYear,
    details: [],
  };

  for (const student of studentRows || []) {
    if (!student.student_id || !student.user_id) {
      results.skipped += 1;
      continue;
    }

    const { data: grades, error: gradesError } = await supabase
      .from("student_grades")
      .select("id, grade, created_at")
      .eq("user_id", student.user_id)
      .order("created_at", { ascending: true });

    if (gradesError) throw gradesError;

    if (!grades?.length) {
      results.skipped += 1;
      continue;
    }

    const prediction = buildPredictionFromGrades(grades);
    const recommendation = buildPerformanceRecommendation(
      prediction.risk_level,
      prediction.current_gpa,
      prediction.predicted_gpa,
    );

    const upsertResult = await upsertPerformancePrediction({
      studentId: student.student_id,
      academicYear,
      currentGpa: prediction.current_gpa,
      predictedGpa: prediction.predicted_gpa,
      riskLevel: prediction.risk_level,
      recommendation,
    });

    results.synced += 1;
    results.details.push(upsertResult);
  }

  return results;
};

const enrichForecastRows = async (rows) => {
  const studentIds = [...new Set((rows || []).map((row) => row.student_id).filter(Boolean))];
  if (studentIds.length === 0) return rows || [];

  const { data: infoRows, error: infoError } = await supabase
    .from("student_info")
    .select("student_id, user_id, year_level, program")
    .in("student_id", studentIds);

  if (infoError) throw infoError;

  const userIds = [
    ...new Set((infoRows || []).map((row) => row.user_id).filter(Boolean)),
  ];

  let usersById = new Map();
  if (userIds.length > 0) {
    const { data: userRows, error: usersError } = await supabase
      .from("users")
      .select("id, full_name, email, role")
      .in("id", userIds)
      .eq("role", "student");

    if (usersError) throw usersError;
    usersById = new Map((userRows || []).map((user) => [user.id, user]));
  }

  const activeInfoRows = (infoRows || []).filter((row) =>
    usersById.has(row.user_id),
  );
  const activeUserIds = [
    ...new Set(activeInfoRows.map((row) => row.user_id).filter(Boolean)),
  ];
  const resolvedStudentIds = await getResolvedStudentUserIds(activeUserIds);
  const infoByStudentId = new Map(
    activeInfoRows.map((row) => [row.student_id, row]),
  );

  return (rows || []).flatMap((row) => {
    const info = infoByStudentId.get(row.student_id);
    const user = info?.user_id ? usersById.get(info.user_id) : null;
    if (!info || !user) return [];

    const resolvedName =
      user?.full_name?.trim() ||
      (user?.email ? user.email.split("@")[0] : "") ||
      row.student_id ||
      "Unknown Student";

    return [{
      ...row,
      risk_level: resolvedStudentIds.has(info?.user_id)
        ? "Low"
        : row.risk_level,
      full_name: resolvedName,
      year_level: info?.year_level || "N/A",
      program: info?.program || row.program || "N/A",
    }];
  });
};

export const getAcademicPerformanceForecasts = async ({
  academicYear = DEFAULT_ACADEMIC_YEAR,
  riskLevel = "",
  program = "",
  search = "",
}) => {
  let query = supabase.from(FORECAST_VIEW).select("*");

  if (academicYear) {
    query = query.eq("academic_year", academicYear);
  }

  const { data, error } = await query.order("full_name", { ascending: true });
  if (error) throw error;

  let forecasts = await enrichForecastRows(data || []);

  if (program && program !== "All") {
    forecasts = forecasts.filter((row) => row.program === program);
  }

  if (riskLevel && riskLevel !== "All") {
    forecasts = forecasts.filter((row) => row.risk_level === riskLevel);
  }

  const normalizedSearch = search.trim().toLowerCase();
  if (normalizedSearch) {
    forecasts = forecasts.filter(
      (row) =>
        String(row.full_name || "").toLowerCase().includes(normalizedSearch) ||
        String(row.student_id || "").toLowerCase().includes(normalizedSearch) ||
        String(row.program || "").toLowerCase().includes(normalizedSearch),
    );
  }

  const mae =
    forecasts.length > 0
      ? Number(
          (
            forecasts.reduce((sum, row) => sum + Number(row.abs_error || 0), 0) /
            forecasts.length
          ).toFixed(2),
        )
      : 0;

  const summary = {
    totalStudents: forecasts.length,
    mae,
    moderateRisk: forecasts.filter((row) => row.risk_level === "Medium").length,
    highRisk: forecasts.filter(
      (row) => row.risk_level === "High" || row.risk_level === "Critical",
    ).length,
  };

  return {
    academicYear,
    forecasts,
    summary,
  };
};

export const getAcademicPerformanceDashboard = async (query = {}) => {
  const academicYear = query.academicYear || DEFAULT_ACADEMIC_YEAR;

  if (query.sync !== "false") {
    await syncAcademicPerformanceRecords(academicYear);
  }

  return getAcademicPerformanceForecasts({
    academicYear,
    riskLevel: query.riskLevel || "",
    program: query.program || "",
    search: query.search || "",
  });
};
