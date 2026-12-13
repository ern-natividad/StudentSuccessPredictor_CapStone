import test from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.JWT_SECRET = "jwt-secret";
process.env.GEMINI_API_KEY = "gemini-api-key";
process.env.BREVO_API_KEY = "brevo-api-key";
process.env.BREVO_SENDER_EMAIL = "sender@example.com";

test("academic forecasts exclude records without an active student account", async () => {
  const [{ supabase }, { getAcademicPerformanceForecasts }] = await Promise.all([
    import("../src/config/supabaseClient.js"),
    import("../src/services/academicPerformanceService.js"),
  ]);
  const originalFrom = supabase.from;
  const activeStudent = {
    id: "student-user-1",
    full_name: "Active Student",
    email: "active@example.edu",
    role: "student",
  };
  const forecastRows = [
    { student_id: "STU-001", academic_year: "2026-2027" },
    { student_id: "STU-DELETED", academic_year: "2026-2027" },
  ];
  const studentInfoRows = [
    {
      student_id: "STU-001",
      user_id: activeStudent.id,
      year_level: "2nd Year",
      program: "Computer Engineering",
    },
    {
      student_id: "STU-DELETED",
      user_id: "deleted-user-id",
      year_level: "2nd Year",
      program: "Computer Engineering",
    },
  ];

  supabase.from = (table) => {
    const query = {
      filters: [],
      select() {
        return this;
      },
      eq(column, value) {
        this.filters.push(["eq", column, value]);
        return this;
      },
      in(column, values) {
        this.filters.push(["in", column, values]);
        return this;
      },
      order() {
        return this;
      },
      then(resolve, reject) {
        let data = [];
        if (table === "vw_academic_performance_forecasting") {
          data = forecastRows;
        } else if (table === "student_info") {
          data = studentInfoRows;
        } else if (table === "users") {
          data = query.filters.some(
            ([type, column, value]) =>
              type === "eq" && column === "role" && value === "student",
          )
            ? [activeStudent]
            : [];
        }

        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return query;
  };

  try {
    const result = await getAcademicPerformanceForecasts({
      academicYear: "2026-2027",
    });

    assert.deepEqual(
      result.forecasts.map((forecast) => forecast.student_id),
      ["STU-001"],
    );
    assert.equal(result.summary.totalStudents, 1);
  } finally {
    supabase.from = originalFrom;
  }
});
