import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import { useAuth } from "../../../hooks/useAuth";
import { useDashboard } from "../../../hooks/useDashboard";
import { useListPagination } from "../../../hooks/useListPagination";
import { useToast } from "../../../components/Common/useToast";
import ConfirmModal from "../../../components/Common/ConfirmModal";
import ListPagination from "../../../components/Common/ListPagination";
import { usePrograms } from "../../../hooks/usePrograms";
import {
  api,
  getDashboardDataInvalidatedEvent,
} from "../../../services/api";
import { getPublishedCurricula } from "../../../services/curriculumService";
import { upsertStudentInfo } from "../../../services/studentInfoService";
import { AUTH_ROLES } from "../../../utils/constants";
import {
  getCourseLab,
  getCourseLec,
  getCourseTotalUnits,
} from "../../../utils/curriculumAppraisalUtils";
import {
  SEMESTER_FILTER_OPTIONS,
  SEMESTER_FORM_OPTIONS,
  SEMESTER_INFO_TEXT,
  SCHOOL_YEAR_INFO_TEXT,
  formatSemesterCode,
  formatSchoolYear,
  buildSchoolYearOptions,
  getCurrentAcademicYear,
  getSchoolYearFromRecord,
  getUniqueAcademicYears,
  groupGradesBySchoolYearAndSemester,
  matchesSchoolYearFilter,
  matchesSemesterFilter,
  normalizeSemesterCode,
} from "../../../utils/gradeSemesterUtils";
import {
  areAllSectionsSelected,
  getStaffSectionLabel,
  getStudentSectionValue,
  parseAssignedSections,
} from "../../../utils/adviserAssignmentUtils";
import {
  GRADE_INPUT_HELP_TEXT,
  isAlertGrade,
  isAlertRemark,
  isValidGradeValue,
  normalizeGradeValue,
  remarksFromGrade,
} from "../../../utils/gradeValueUtils";
import styles from "../../../styles/Dashboard.module.css";
import commonStyles from "../../../styles/Common.module.css";
import { downloadStyledExcel } from "../../../utils/exportStyledExcel";
import ExcelGradeUploader from "../components/ExcelGradeUploader";
import StudentAccountUploader from "../components/StudentAccountUploader";

const YEAR_LEVEL_OPTIONS = AUTH_ROLES.student.groupOptions;
const RISK_LEVEL_OPTIONS = ["Low", "Medium", "High", "Critical"];
const RISK_DATA_BATCH_SIZE = 100;
const REMARKS_OPTIONS = ["Pass", "Fail", "INC", "AW", "UW"];

const normalizeRiskLevel = (value) =>
  RISK_LEVEL_OPTIONS.find(
    (riskLevel) =>
      riskLevel.toLowerCase() === String(value ?? "").trim().toLowerCase(),
  ) || "Not available";

const createEmptyGradeForm = () => ({
  subjectCode: "",
  subject: "",
  semester: "1",
  schoolYear: getCurrentAcademicYear(),
  grade: "",
  remarks: "",
});

const createEmptyGradeBatch = (yearLevel = "") => ({
  semester: "1",
  schoolYear: getCurrentAcademicYear(),
  yearLevel,
  rows: [],
});

const modalFieldLabelStyle = {
  fontSize: "0.825rem",
  color: "#334155",
  fontWeight: "600",
};

const modalFieldInputStyle = {
  padding: "0.65rem 0.85rem",
  borderRadius: "8px",
  border: "1px solid #cbd5e1",
  fontSize: "0.9rem",
  color: "#0f172a",
  backgroundColor: "#ffffff",
  outline: "none",
  width: "100%",
  boxSizing: "border-box",
};

const normalizeGradeFormValue = (value) => normalizeGradeValue(value) || "";

const normalizeGradeInput = (value) => {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (/^\d*\.?\d*$/.test(normalized)) return normalized;
  if (["I", "IN", "INC", "A", "AW", "U", "UW"].includes(normalized)) {
    return normalized;
  }
  return null;
};

const normalizeRemarksInput = (value) =>
  String(value ?? "").replace(/[^a-z0-9 ]/gi, "");

const normalizeCourseCode = (value) =>
  String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

const getAcademicYearStart = (value) => {
  const match = String(value ?? "")
    .trim()
    .match(/^(\d{4})\s*[-–/]\s*(\d{4})$/);
  if (!match || Number(match[2]) !== Number(match[1]) + 1) return null;
  return Number(match[1]);
};

const getCourseYearLevel = (value) => {
  const match = String(value ?? "").match(/\d+/);
  return match ? Number(match[0]) : null;
};

const getYearLevelOption = (value) =>
  YEAR_LEVEL_OPTIONS.find(
    (option) => getCourseYearLevel(option) === getCourseYearLevel(value),
  ) || "";

const resolveGradeCourseUnits = (record, curricula, program) => {
  const schoolYearStart = getAcademicYearStart(
    getSchoolYearFromRecord(record),
  );
  const semester = normalizeSemesterCode(record.semester);
  const courseCode = normalizeCourseCode(record.subject_code);
  if (!schoolYearStart || !semester || !courseCode || !program) return null;

  const candidates = (curricula || []).flatMap((curriculum) => {
    if (
      String(curriculum.program || "").trim().toLowerCase() !==
      String(program).trim().toLowerCase()
    ) {
      return [];
    }

    const cohortStartYear = getAcademicYearStart(curriculum.academicYear);
    if (!cohortStartYear) return [];

    return (Array.isArray(curriculum.courses) ? curriculum.courses : [])
      .filter((course) => {
        const yearLevel = getCourseYearLevel(course.yearLevel);
        return (
          normalizeCourseCode(course.code) === courseCode &&
          normalizeSemesterCode(course.semester) === semester &&
          yearLevel !== null &&
          cohortStartYear + yearLevel - 1 === schoolYearStart
        );
      })
      .map((course) => ({
        lecture: getCourseLec(course),
        lab: getCourseLab(course),
        total: getCourseTotalUnits(course),
      }));
  });

  const uniqueCandidates = [
    ...new Map(
      candidates.map((units) => [
        `${units.lecture}|${units.lab}|${units.total}`,
        units,
      ]),
    ).values(),
  ];
  return uniqueCandidates.length === 1 ? uniqueCandidates[0] : null;
};

const formatUnits = (value) =>
  Number.isInteger(value)
    ? String(value)
    : String(Number(value.toFixed(2)));

const normalizeRemarksValue = (value) => {
  const raw = String(value ?? "").trim();
  if (REMARKS_OPTIONS.includes(raw)) return raw;
  const lower = raw.toLowerCase();
  if (lower.includes("fail")) return "Fail";
  if (lower === "aw" || lower.includes("authorized withdrawal")) return "AW";
  if (lower === "uw" || lower.includes("unauthorized withdrawal")) return "UW";
  if (lower === "inc" || lower.includes("incomplete")) return "INC";
  if (lower.includes("pass")) return "Pass";
  return "Pass";
};

const createEmptyStudentInfoForm = (defaultProgram = "") => ({
  student_id: "",
  department: "Engineering",
  program: defaultProgram,
  section: "",
  year_level: YEAR_LEVEL_OPTIONS[0],
  school_year: "",
  risk_level: "Low",
});

const getStudentSectionLabel = (student, getSectionById) =>
  getStaffSectionLabel(getStudentSectionValue(student), getSectionById);

const StudentManagementPage = () => {
  const { user } = useAuth();
  const toast = useToast();
  const { programNames } = usePrograms();
  const {
    students,
    staffMembers,
    sections,
    getStudentsForStaff,
    getSectionById,
    updateStudentGradeRecord,
    updateStudentInfoRecord,
    directoryLoading,
    directoryError,
    refreshStudentDirectory,
  } = useDashboard();

  const isAdmin = user?.role === "admin";
  const [deletedStudentUserIds, setDeletedStudentUserIds] = useState(
    () => new Set(),
  );

  const loggedInStaff = useMemo(() => {
    if (!user || user.role !== "staff") return null;

    return (
      staffMembers.find(
        (staff) =>
          staff.id === user.id ||
          staff.email?.toLowerCase() === (user.email || "").toLowerCase(),
      ) || null
    );
  }, [staffMembers, user]);

  const displayStudentList = useMemo(() => {
    let scopedStudents;
    // Admins see every student, with or without a section assignment.
    if (isAdmin) {
      scopedStudents = students;
    } else if (loggedInStaff) {
      scopedStudents = getStudentsForStaff(loggedInStaff.id);
    } else {
      scopedStudents = [];
    }

    return scopedStudents.filter(
      (student) => !deletedStudentUserIds.has(student.user_id),
    );
  }, [
    deletedStudentUserIds,
    getStudentsForStaff,
    isAdmin,
    loggedInStaff,
    students,
  ]);

  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [studentFilters, setStudentFilters] = useState({
    yearLevel: "",
    program: "",
    section: "",
    riskLevel: "",
  });
  const [predictionsByUserId, setPredictionsByUserId] = useState({});
  const [riskDataLoading, setRiskDataLoading] = useState(false);
  const [riskDataResolvedCount, setRiskDataResolvedCount] = useState(0);
  const [riskDataError, setRiskDataError] = useState("");
  const [riskDataRefreshVersion, setRiskDataRefreshVersion] = useState(0);
  const loadedRiskDataUserIds = useRef(new Set());
  const [predictionStudent, setPredictionStudent] = useState(null);
  const [predictionStatus, setPredictionStatus] = useState("idle");
  const [predictionMessage, setPredictionMessage] = useState("");
  const [importMode, setImportMode] = useState("");
  const [isGradeModalOpen, setIsGradeModalOpen] = useState(false);
  const [isEditStudentModalOpen, setIsEditStudentModalOpen] = useState(false);
  const [isGradeHistoryModalOpen, setIsGradeHistoryModalOpen] = useState(false);
  const [semesterFilter, setSemesterFilter] = useState("");
  const [schoolYearFilter, setSchoolYearFilter] = useState("");
  const [isSavingGrade, setIsSavingGrade] = useState(false);
  const [isSavingStudentInfo, setIsSavingStudentInfo] = useState(false);
  const [isSavingEditGrade, setIsSavingEditGrade] = useState(false);
  const [isDeletingGrade, setIsDeletingGrade] = useState(false);
  const [gradeBatch, setGradeBatch] = useState(createEmptyGradeBatch);
  const [editGradeForm, setEditGradeForm] = useState(createEmptyGradeForm);
  const [editingGradeRecord, setEditingGradeRecord] = useState(null);
  const [deletingGradeRecord, setDeletingGradeRecord] = useState(null);
  const [studentToDelete, setStudentToDelete] = useState(null);
  const [isDeletingStudent, setIsDeletingStudent] = useState(false);
  const [selectedGradeIds, setSelectedGradeIds] = useState(new Set());
  const [studentInfoForm, setStudentInfoForm] = useState(
    createEmptyStudentInfoForm,
  );
  const [studentGrades, setStudentGrades] = useState([]);
  const [gradesLoading, setGradesLoading] = useState(false);
  const [gradesError, setGradesError] = useState("");
  const [publishedCurricula, setPublishedCurricula] = useState([]);
  const [eligibleSubjectsResult, setEligibleSubjectsResult] = useState(null);

  const effectiveSelectedStudentId =
    selectedStudentId || displayStudentList[0]?.student_id || "";
  const selectedStudent = useMemo(
    () =>
      displayStudentList.find(
        (student) => student.student_id === effectiveSelectedStudentId,
      ) ||
      displayStudentList[0] ||
      null,
    [displayStudentList, effectiveSelectedStudentId],
  );
  const eligibleSubjectsRequestKey = JSON.stringify({
    studentId: selectedStudent?.user_id,
    schoolYear: gradeBatch.schoolYear,
    yearLevel: gradeBatch.yearLevel,
    semester: gradeBatch.semester,
    grades: studentGrades.map((grade) => [
      grade.id,
      grade.subject_code,
      grade.school_year,
      grade.semester,
      grade.grade,
    ]),
  });
  const hasCurrentEligibleSubjects =
    eligibleSubjectsResult?.requestKey === eligibleSubjectsRequestKey;
  const eligibleGradeSubjects = hasCurrentEligibleSubjects
    ? eligibleSubjectsResult.subjects
    : [];
  const eligibleSubjectsError = hasCurrentEligibleSubjects
    ? eligibleSubjectsResult.error
    : "";
  const eligibleSubjectsLoading =
    isGradeModalOpen &&
    Boolean(gradeBatch.yearLevel) &&
    !hasCurrentEligibleSubjects;

  const pendingGradeCount = gradeBatch.rows.filter(
    (row) =>
      String(row.grade || "").trim() &&
      (!row.existingGrade ||
        normalizeGradeValue(row.grade) !==
          normalizeGradeValue(row.existingGrade.grade) ||
        String(row.remarks || "").trim() !==
          String(row.existingGrade.remarks || "").trim()),
  ).length;

  const gradeUnitsById = useMemo(
    () =>
      new Map(
        studentGrades.map((record) => [
          record.id,
          resolveGradeCourseUnits(
            record,
            publishedCurricula,
            selectedStudent?.program,
          ),
        ]),
      ),
    [studentGrades, publishedCurricula, selectedStudent?.program],
  );

  const filteredStudentGrades = useMemo(
    () =>
      studentGrades.filter(
        (record) =>
          matchesSemesterFilter(record.semester, semesterFilter) &&
          matchesSchoolYearFilter(record, schoolYearFilter),
      ),
    [schoolYearFilter, semesterFilter, studentGrades],
  );

  const gradeHistorySections = useMemo(() => {
    // When viewing all semesters, separate rows into school-year + semester blocks.
    if (!semesterFilter) {
      return groupGradesBySchoolYearAndSemester(filteredStudentGrades);
    }

    return [
      {
        key: "filtered-semester",
        label: null,
        records: filteredStudentGrades,
      },
    ];
  }, [filteredStudentGrades, semesterFilter]);

  const schoolYearFilterOptions = useMemo(() => {
    const yearsFromRecords = getUniqueAcademicYears(studentGrades);
    return [
      { value: "", label: "All school years" },
      ...yearsFromRecords.map((year) => ({
        value: year,
        label: `SY ${year}`,
      })),
    ];
  }, [studentGrades]);

  const schoolYearFormOptions = useMemo(() => {
    const currentYear = getCurrentAcademicYear();
    const yearsFromRecords = getUniqueAcademicYears(studentGrades);
    return [...new Set([currentYear, ...yearsFromRecords])].sort(
      (left, right) => right.localeCompare(left),
    );
  }, [studentGrades]);

  useEffect(() => {
    let isMounted = true;
    getPublishedCurricula()
      .then((curricula) => {
        if (isMounted) setPublishedCurricula(curricula);
      })
      .catch((error) => {
        if (isMounted) {
          toast.error(
            error.message || "Unable to load curricula for grade units.",
          );
        }
      });

    return () => {
      isMounted = false;
    };
  }, [toast]);

  useEffect(() => {
    if (!isGradeModalOpen || !selectedStudent || !gradeBatch.yearLevel) {
      return undefined;
    }

    let isMounted = true;
    api
      .getEligibleGradeSubjects(
        selectedStudent.user_id,
        gradeBatch.semester,
        gradeBatch.yearLevel,
      )
      .then(({ subjects = [] }) => {
        if (!isMounted) return;
        setEligibleSubjectsResult({
          requestKey: eligibleSubjectsRequestKey,
          subjects,
          error: "",
        });
        const existingByCode = new Map();
        studentGrades
          .filter(
            (record) =>
              getSchoolYearFromRecord(record) === gradeBatch.schoolYear &&
              normalizeSemesterCode(record.semester) === gradeBatch.semester &&
              (!record.year_level ||
                getCourseYearLevel(record.year_level) ===
                  getCourseYearLevel(gradeBatch.yearLevel)),
          )
          .forEach((record) => {
            const code = normalizeCourseCode(record.subject_code);
            if (code && !existingByCode.has(code)) {
              existingByCode.set(code, record);
            }
          });
        setGradeBatch((previous) => ({
          ...previous,
          rows: subjects.map((course) => {
            const existing = existingByCode.get(
              normalizeCourseCode(course.code),
            );
            return {
              id: `grade-row-${course.code}`,
              subjectCode: course.code,
              subject: course.title,
              prerequisites: course.prerequisites || "",
              lec: course.lec || 0,
              lab: course.lab || 0,
              units: course.units || 0,
              grade: existing?.grade || "",
              remarks: existing?.remarks || "",
              existingGrade: existing || null,
            };
          }),
        }));
      })
      .catch((error) => {
        if (!isMounted) return;
        setEligibleSubjectsResult({
          requestKey: eligibleSubjectsRequestKey,
          subjects: [],
          error:
            error.message || "Unable to load subjects from the curriculum.",
        });
      });

    return () => {
      isMounted = false;
    };
  }, [
    gradeBatch.schoolYear,
    gradeBatch.semester,
    gradeBatch.yearLevel,
    eligibleSubjectsRequestKey,
    isGradeModalOpen,
    selectedStudent,
    studentGrades,
  ]);

  useEffect(() => {
    const loadGrades = async () => {
      if (!selectedStudent) return;
      setGradesLoading(true);
      setGradesError("");
      try {
        const result = await api.getStudentGrades(selectedStudent.user_id);
        setStudentGrades(result.grades || []);
      } catch (error) {
        setGradesError(error.message || "Unable to load student grades.");
        setStudentGrades([]);
      } finally {
        setGradesLoading(false);
      }
    };

    loadGrades();
  }, [selectedStudent]);

  const studentTableRows = useMemo(
    () =>
      displayStudentList.map((student) => {
        const prediction = predictionsByUserId[student.user_id] || null;
        return {
          ...student,
          current_gpa:
            prediction?.current_gpa ?? prediction?.current_gwa ?? null,
          predicted_gpa:
            prediction?.predicted_gpa ?? prediction?.predicted_gwa ?? null,
          selected_model: prediction?.selected_model ?? null,
          method: prediction?.method ?? null,
          risk_level: normalizeRiskLevel(
            prediction?.risk_level || student.risk_level,
          ),
          sectionName: getStudentSectionLabel(student, getSectionById),
        };
      }),
    [displayStudentList, getSectionById, predictionsByUserId],
  );

  const riskLevelCounts = useMemo(
    () =>
      Object.fromEntries(
        RISK_LEVEL_OPTIONS.map((riskLevel) => [
          riskLevel,
          studentTableRows.filter(
            (student) => student.risk_level === riskLevel,
          ).length,
        ]),
      ),
    [studentTableRows],
  );

  const studentFilterOptions = useMemo(() => {
    const getUniqueValues = (values) =>
      [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))]
        .sort((left, right) => left.localeCompare(right));

    return {
      yearLevels: getUniqueValues(
        studentTableRows.map((student) => student.yearLevel || student.year_level),
      ),
      programs: getUniqueValues(
        studentTableRows.map((student) => student.program || student.department),
      ),
      sections: getUniqueValues(
        studentTableRows.map((student) => student.sectionName),
      ),
    };
  }, [studentTableRows]);

  const studentFilterCandidateRows = useMemo(() => {
    const searchTerm = studentSearch.trim().toLowerCase();

    return studentTableRows
      .filter((student) => {
        const yearLevel = String(
          student.yearLevel || student.year_level || "",
        ).trim();
        const program = String(
          student.program || student.department || "",
        ).trim();

        return (
          (!studentFilters.yearLevel ||
            yearLevel === studentFilters.yearLevel) &&
          (!studentFilters.program || program === studentFilters.program) &&
          (!studentFilters.section ||
            student.sectionName === studentFilters.section) &&
          (!searchTerm ||
            [student.full_name, student.student_id]
              .some((value) => String(value || "").toLowerCase().includes(searchTerm)))
        );
      });
  }, [
    studentFilters.program,
    studentFilters.section,
    studentFilters.yearLevel,
    studentSearch,
    studentTableRows,
  ]);

  const filteredStudentRows = useMemo(
    () =>
      studentFilterCandidateRows
        .filter(
          (student) =>
            !studentFilters.riskLevel ||
            student.risk_level === studentFilters.riskLevel,
        )
        .map((student, index) => ({ ...student, rowIndex: index + 1 })),
    [studentFilterCandidateRows, studentFilters.riskLevel],
  );

  const {
    currentPage,
    setCurrentPage,
    pageItems: paginatedStudentRows,
    totalItems: studentTotalItems,
    totalPages: studentTotalPages,
    pageSize: studentPageSize,
  } = useListPagination(filteredStudentRows, {
    pageSize: 10,
    resetKey: `${studentSearch}|${studentFilters.yearLevel}|${studentFilters.program}|${studentFilters.section}|${studentFilters.riskLevel}|${displayStudentList.length}`,
  });

  const directoryRiskUserIds = useMemo(
    () => [...new Set(displayStudentList.map((student) => student.user_id).filter(Boolean))],
    [displayStudentList],
  );
  const prioritizedRiskUserIds = useMemo(
    () =>
      studentFilters.riskLevel
        ? studentFilterCandidateRows.map((student) => student.user_id).filter(Boolean)
        : paginatedStudentRows.map((student) => student.user_id).filter(Boolean),
    [
      paginatedStudentRows,
      studentFilterCandidateRows,
      studentFilters.riskLevel,
    ],
  );
  const directoryRiskUserIdsRef = useRef(directoryRiskUserIds);
  const prioritizedRiskUserIdsRef = useRef(prioritizedRiskUserIds);
  const directoryRiskUserIdsKey = directoryRiskUserIds.join("|");
  const prioritizedRiskUserIdsKey = prioritizedRiskUserIds.join("|");

  useEffect(() => {
    directoryRiskUserIdsRef.current = directoryRiskUserIds;
    prioritizedRiskUserIdsRef.current = prioritizedRiskUserIds;
  }, [directoryRiskUserIds, prioritizedRiskUserIds]);

  useEffect(() => {
    const handleDashboardDataInvalidated = () => {
      loadedRiskDataUserIds.current.clear();
      setPredictionsByUserId({});
      setRiskDataResolvedCount(0);
      setRiskDataError("");
      setRiskDataRefreshVersion((version) => version + 1);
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
  }, []);

  useEffect(() => {
    let isCurrentRequest = true;
    const directoryIds = directoryRiskUserIdsRef.current;
    const prioritizedIds = prioritizedRiskUserIdsRef.current.filter(
      (userId) => directoryIds.includes(userId),
    );
    const loadOrder = [
      ...new Set([...prioritizedIds, ...directoryIds]),
    ];
    const missingIds = loadOrder.filter(
      (userId) => !loadedRiskDataUserIds.current.has(userId),
    );
    setRiskDataResolvedCount(
      directoryIds.filter((userId) =>
        loadedRiskDataUserIds.current.has(userId),
      ).length,
    );
    if (missingIds.length === 0) {
      setRiskDataLoading(false);
      setRiskDataError("");
      return () => {
        isCurrentRequest = false;
      };
    }

    setRiskDataLoading(true);
    setRiskDataError("");

    const loadRiskData = async () => {
      for (
        let offset = 0;
        offset < missingIds.length;
        offset += RISK_DATA_BATCH_SIZE
      ) {
        const batch = missingIds.slice(offset, offset + RISK_DATA_BATCH_SIZE);
        const result = await api.getStudentPredictions(batch);
        if (!isCurrentRequest) return;
        if (!result || !Array.isArray(result.predictions)) {
          throw new Error("The risk data response was invalid.");
        }

        const predictionsById = new Map(
          result.predictions.map((item) => [item.user_id, item.prediction || null]),
        );
        const missingResults = batch.filter(
          (userId) => !predictionsById.has(userId),
        );
        if (missingResults.length > 0) {
          throw new Error("The risk data response was incomplete.");
        }

        batch.forEach((userId) => loadedRiskDataUserIds.current.add(userId));
        setPredictionsByUserId((current) => ({
          ...current,
          ...Object.fromEntries(
            batch.map((userId) => [userId, predictionsById.get(userId)]),
          ),
        }));
        setRiskDataResolvedCount(
          directoryIds.filter((userId) =>
            loadedRiskDataUserIds.current.has(userId),
          ).length,
        );
      }

      if (isCurrentRequest) setRiskDataLoading(false);
    };

    loadRiskData().catch((error) => {
      if (!isCurrentRequest) return;
      setRiskDataLoading(false);
      setRiskDataError(error.message || "Unable to load current student risk data.");
    });

    return () => {
      isCurrentRequest = false;
    };
  }, [
    directoryRiskUserIdsKey,
    prioritizedRiskUserIdsKey,
    riskDataRefreshVersion,
  ]);

  const handleStudentExport = async () => {
    if (filteredStudentRows.length === 0) {
      toast.error("No students available to export.");
      return;
    }

    try {
      await downloadStyledExcel({
        fileName: isAdmin ? "all-students.xlsx" : "assigned-students.xlsx",
        sheetName: "Students",
        title: isAdmin ? "All Students Directory" : "Assigned Students Directory",
        subtitle: "WMSU HAWKS · Student Success Predictor",
        meta: [
          { label: "Students", value: String(filteredStudentRows.length) },
          {
            label: "Risk level",
            value: studentFilters.riskLevel || "All risk levels",
          },
          { label: "Search", value: studentSearch.trim() || "None" },
        ],
        columns: [
          { header: "Student ID", width: 16 },
          { header: "Name", width: 28 },
          { header: "Program", width: 24 },
          { header: "Section", width: 16 },
          { header: "Year Level", width: 14 },
          { header: "Risk Level", width: 14, align: "center" },
        ],
        rows: filteredStudentRows.map((student) => [
          student.student_id,
          student.full_name,
          student.program || student.department || "",
          student.sectionName,
          student.yearLevel || student.year_level || "",
          student.risk_level,
        ]),
      });
      toast.success("Student list exported as Excel.");
    } catch (error) {
      console.error("Unable to export student list:", error);
      toast.error("Unable to export student list.");
    }
  };

  const handleGradeBatchMetaChange = (field, value) => {
    setGradeBatch((prev) => ({ ...prev, [field]: value }));
  };

  const handleGradeRowChange = (rowId, field, value) => {
    if (field === "grade") {
      const normalizedValue = normalizeGradeInput(value);
      if (normalizedValue === null) return;
      value = normalizedValue;
    } else if (field === "remarks") {
      value = normalizeRemarksInput(value);
    }

    setGradeBatch((prev) => ({
      ...prev,
      rows: prev.rows.map((row) => {
        if (row.id !== rowId) return row;
        if (field !== "grade") {
          return { ...row, [field]: value };
        }
        const nextRemarks = remarksFromGrade(value);
        const currentAutoRemarks = remarksFromGrade(row.grade);
        const shouldReplaceAutoRemarks =
          !String(row.remarks || "").trim() ||
          String(row.remarks).trim() === currentAutoRemarks;
        return {
          ...row,
          grade: value,
          remarks: nextRemarks
            ? shouldReplaceAutoRemarks
              ? nextRemarks
              : row.remarks
            : String(value).trim()
              ? row.remarks
              : "",
        };
      }),
    }));
  };

  const handleEditGradeChange = (field, value) => {
    setEditGradeForm((prev) => {
      if (field !== "grade") {
        return { ...prev, [field]: value };
      }

      const nextRemarks = remarksFromGrade(value);
      return {
        ...prev,
        grade: value,
        remarks: nextRemarks || (String(value).trim() ? prev.remarks : ""),
      };
    });
  };

  const openGradeModal = (studentId) => {
    setSelectedStudentId(studentId);
    const student = displayStudentList.find(
      (item) => item.student_id === studentId,
    );
    setGradeBatch(
      createEmptyGradeBatch(
        getYearLevelOption(student?.yearLevel || student?.year_level),
      ),
    );
    setEligibleSubjectsResult(null);
    setIsGradeModalOpen(true);
  };

  const openPredictionModal = (student) => {
    setPredictionStudent(student);
    setPredictionStatus("idle");
    setPredictionMessage("");
  };

  const closePredictionModal = () => {
    setPredictionStudent(null);
    setPredictionStatus("idle");
    setPredictionMessage("");
  };

  const generatePythonForecast = async () => {
    if (!predictionStudent || predictionStatus === "loading") return;
    setPredictionStatus("loading");
    setPredictionMessage("");

    try {
      const result = await api.generateStudentPythonForecast(
        predictionStudent.user_id,
      );
      if (!result.prediction) {
        setPredictionStatus("empty");
        setPredictionMessage(
          result.message || "The Python model could not generate a forecast for this student.",
        );
        return;
      }

      setPredictionsByUserId((current) => ({
        ...current,
        [predictionStudent.user_id]: result.prediction,
      }));
      setPredictionStatus("success");
    } catch (error) {
      setPredictionStatus("error");
      setPredictionMessage(
        error.message || "Unable to reach the Python forecast service. Please retry.",
      );
    }
  };

  const closeGradeModal = () => {
    setIsGradeModalOpen(false);
  };

  const openEditGradeModal = (record) => {
    const semesterCode = formatSemesterCode(record.semester);
    setEditingGradeRecord(record);
    setEditGradeForm({
      subjectCode: record.subject_code || "",
      subject: record.subject_name || "",
      semester: semesterCode === "—" ? "1" : semesterCode,
      schoolYear: getSchoolYearFromRecord(record),
      grade: normalizeGradeFormValue(record.grade),
      remarks:
        remarksFromGrade(record.grade) || normalizeRemarksValue(record.remarks),
    });
  };

  const closeEditGradeModal = () => {
    setEditingGradeRecord(null);
    setEditGradeForm(createEmptyGradeForm());
  };

  const openDeleteGradeModal = (record) => {
    setDeletingGradeRecord(record);
  };

  const closeDeleteGradeModal = () => {
    setDeletingGradeRecord(null);
  };

  const openEditStudentModal = (studentId) => {
    const student = displayStudentList.find(
      (entry) => entry.student_id === studentId,
    );
    if (!student) return;

    const resolvedProgram =
      student.program ||
      (programNames.includes(student.department)
        ? student.department
        : programNames[0] || "");

    setSelectedStudentId(studentId);
    setStudentInfoForm({
      student_id: student.student_id || "",
      department: student.department || "Engineering",
      program: resolvedProgram,
      section: student.section || student.assignedSectionId || "",
      year_level:
        student.yearLevel || student.year_level || YEAR_LEVEL_OPTIONS[0],
      school_year: student.school_year || "",
      risk_level: student.risk_level || "Low",
    });
    setIsEditStudentModalOpen(true);
  };

  const closeEditStudentModal = () => {
    setIsEditStudentModalOpen(false);
  };

  const handleDeleteStudent = async () => {
    if (!studentToDelete?.user_id || isDeletingStudent) return;

    setIsDeletingStudent(true);
    try {
      const result = await api.deleteAccount(studentToDelete.user_id);
      setDeletedStudentUserIds((currentIds) =>
        new Set([...currentIds, studentToDelete.user_id]),
      );
      setSelectedStudentId((currentId) =>
        currentId === studentToDelete.student_id ? "" : currentId,
      );
      setStudentToDelete(null);
      refreshStudentDirectory();
      toast.success(
        result?.message ||
          `${studentToDelete.full_name || "Student"} deleted successfully.`,
      );
    } catch (error) {
      toast.error(error.message || "Unable to delete the student account.");
    } finally {
      setIsDeletingStudent(false);
    }
  };

  const handleStudentInfoChange = (field, value) => {
    setStudentInfoForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleSaveStudentInfo = async () => {
    if (!selectedStudent) return;

    if (!studentInfoForm.student_id.trim()) {
      toast.error("Student ID is required.");
      return;
    }
    const schoolYearMatch = studentInfoForm.school_year.match(
      /^(\d{4})-(\d{4})$/,
    );
    if (
      !schoolYearMatch ||
      Number(schoolYearMatch[2]) !== Number(schoolYearMatch[1]) + 1
    ) {
      toast.error("Select the student's current school year.");
      return;
    }

    try {
      setIsSavingStudentInfo(true);
      const updatedInfo = await upsertStudentInfo(selectedStudent.user_id, {
        student_id: studentInfoForm.student_id,
        department: studentInfoForm.department,
        program: studentInfoForm.program,
        section: studentInfoForm.section,
        year_level: studentInfoForm.year_level,
        school_year: studentInfoForm.school_year,
        risk_level: studentInfoForm.risk_level,
      });

      updateStudentInfoRecord(selectedStudent.student_id, updatedInfo);

      if (updatedInfo.student_id !== selectedStudent.student_id) {
        setSelectedStudentId(updatedInfo.student_id);
      }

      setIsEditStudentModalOpen(false);
      toast.success("Student information updated.");
    } catch (error) {
      toast.error(error.message || "Unable to update student information.");
    } finally {
      setIsSavingStudentInfo(false);
    }
  };

  const openGradeHistoryModal = (studentId) => {
    setSelectedStudentId(studentId);
    setSemesterFilter("");
    setSchoolYearFilter("");
    setSelectedGradeIds(new Set());
    setIsGradeHistoryModalOpen(true);
  };

  const closeGradeHistoryModal = () => {
    setIsGradeHistoryModalOpen(false);
    setSelectedGradeIds(new Set());
  };

  const toggleGradeSelection = (gradeId) => {
    setSelectedGradeIds((currentIds) => {
      const nextIds = new Set(currentIds);
      if (nextIds.has(gradeId)) nextIds.delete(gradeId);
      else nextIds.add(gradeId);
      return nextIds;
    });
  };

  const toggleAllVisibleGrades = () => {
    setSelectedGradeIds((currentIds) => {
      const visibleIds = filteredStudentGrades.map((record) => record.id);
      const allSelected =
        visibleIds.length > 0 && visibleIds.every((id) => currentIds.has(id));
      if (allSelected) {
        return new Set(
          [...currentIds].filter((id) => !visibleIds.includes(id)),
        );
      }
      return new Set([...currentIds, ...visibleIds]);
    });
  };

  const openBulkDeleteModal = () => {
    if (selectedGradeIds.size === 0) return;
    setDeletingGradeRecord({ bulk: true, count: selectedGradeIds.size });
  };

  const handleAddGrade = async () => {
    if (!selectedStudent) return;

    if (!gradeBatch.schoolYear.trim()) {
      toast.error(`School year is required. ${SCHOOL_YEAR_INFO_TEXT}`);
      return;
    }
    if (!gradeBatch.yearLevel) {
      toast.error("Select the student's year level for this school year.");
      return;
    }

    const preparedRows = [];
    for (let index = 0; index < gradeBatch.rows.length; index += 1) {
      const row = gradeBatch.rows[index];
      const gradeValue = String(row.grade || "").trim();
      const remarksValue = String(row.remarks || "").trim();
      if (!row.existingGrade && !gradeValue) continue;
      if (
        row.existingGrade &&
        normalizeGradeValue(gradeValue) ===
          normalizeGradeValue(row.existingGrade.grade) &&
        remarksValue === String(row.existingGrade.remarks || "").trim()
      ) {
        continue;
      }
      const selectedGrade = normalizeGradeValue(row.grade);
      const remarks = remarksValue || remarksFromGrade(selectedGrade);
      if (!isValidGradeValue(selectedGrade)) {
        toast.error(
          `${row.subjectCode}: enter a valid grade. ${GRADE_INPUT_HELP_TEXT}`,
        );
        return;
      }

      preparedRows.push({
        subject_code: row.subjectCode,
        subject_name: row.subject,
        semester: gradeBatch.semester,
        school_year: gradeBatch.schoolYear.trim(),
        year_level: gradeBatch.yearLevel,
        grade: selectedGrade,
        remarks,
      });
    }

    if (preparedRows.length === 0) {
      toast.error("Add at least one subject grade before saving.");
      return;
    }

    try {
      setIsSavingGrade(true);
      const result = await api.createStudentGradesBulk({
        user_id: selectedStudent.user_id,
        grades: preparedRows,
      });
      const savedGrades = result?.grades || [];
      if (savedGrades.length === 0) {
        throw new Error("No grades were saved. Please try again.");
      }

      const mergedGradesById = new Map(
        studentGrades.map((grade) => [grade.id, grade]),
      );
      savedGrades.forEach((grade) => mergedGradesById.set(grade.id, grade));
      const mergedGrades = [...mergedGradesById.values()];
      setStudentGrades(mergedGrades);
      setGradeBatch(createEmptyGradeBatch());
      setIsGradeModalOpen(false);
      updateStudentGradeRecord(selectedStudent.student_id, mergedGrades);
      toast.success(
        savedGrades.length === 1
          ? "Grade record saved successfully."
          : `${savedGrades.length} grade records saved successfully.`,
      );
    } catch (error) {
      toast.error(error.message || "Unable to save the grade records.");
    } finally {
      setIsSavingGrade(false);
    }
  };

  const handleUpdateGrade = async () => {
    if (!editingGradeRecord || !selectedStudent) return;

    const selectedGrade = normalizeGradeValue(editGradeForm.grade);
    const remarks =
      remarksFromGrade(selectedGrade) || editGradeForm.remarks.trim();

    if (
      !editGradeForm.subjectCode.trim() ||
      !editGradeForm.subject.trim() ||
      !editGradeForm.schoolYear.trim() ||
      !isValidGradeValue(selectedGrade)
    ) {
      toast.error(
        `Enter a subject code, description, school year, and a valid grade. ${GRADE_INPUT_HELP_TEXT}`,
      );
      return;
    }

    try {
      setIsSavingEditGrade(true);
      const payload = {
        subject_code: editGradeForm.subjectCode.trim(),
        subject_name: editGradeForm.subject.trim(),
        semester: editGradeForm.semester,
        school_year: editGradeForm.schoolYear.trim(),
        grade: selectedGrade,
        remarks,
      };
      const result = await api.updateStudentGrade(
        editingGradeRecord.id,
        payload,
      );
      if (!result?.grade?.subject_code) {
        throw new Error(
          "Grade updated, but subject code was not stored. Restart the backend and try again.",
        );
      }
      const nextGrades = studentGrades.map((record) =>
        record.id === editingGradeRecord.id ? result.grade : record,
      );
      setStudentGrades(nextGrades);
      updateStudentGradeRecord(selectedStudent.student_id, nextGrades);
      closeEditGradeModal();
      toast.success("Grade record updated successfully.");
    } catch (error) {
      toast.error(error.message || "Unable to update the grade record.");
    } finally {
      setIsSavingEditGrade(false);
    }
  };

  const handleDeleteGrade = async () => {
    if (!deletingGradeRecord || !selectedStudent) return;

    try {
      setIsDeletingGrade(true);
      if (deletingGradeRecord.bulk) {
        const selectedIds = [...selectedGradeIds];
        const results = await Promise.allSettled(
          selectedIds.map((gradeId) => api.deleteStudentGrade(gradeId)),
        );
        const deletedIds = selectedIds.filter(
          (_gradeId, index) => results[index].status === "fulfilled",
        );
        const failedCount = results.length - deletedIds.length;
        const nextGrades = studentGrades.filter(
          (record) => !deletedIds.includes(record.id),
        );
        setStudentGrades(nextGrades);
        updateStudentGradeRecord(selectedStudent.student_id, nextGrades);
        setSelectedGradeIds(
          (currentIds) =>
            new Set([...currentIds].filter((id) => !deletedIds.includes(id))),
        );
        closeDeleteGradeModal();
        if (failedCount > 0) {
          toast.error(
            `${deletedIds.length} deleted. ${failedCount} record${failedCount === 1 ? "" : "s"} could not be deleted.`,
          );
        } else {
          toast.success(
            `${deletedIds.length} grade records deleted successfully.`,
          );
        }
        return;
      }

      await api.deleteStudentGrade(deletingGradeRecord.id);
      const nextGrades = studentGrades.filter(
        (record) => record.id !== deletingGradeRecord.id,
      );
      setStudentGrades(nextGrades);
      updateStudentGradeRecord(selectedStudent.student_id, nextGrades);
      setSelectedGradeIds((currentIds) => {
        const nextIds = new Set(currentIds);
        nextIds.delete(deletingGradeRecord.id);
        return nextIds;
      });
      closeDeleteGradeModal();
      toast.success("Grade record deleted successfully.");
    } catch (error) {
      toast.error(error.message || "Unable to delete the grade record.");
    } finally {
      setIsDeletingGrade(false);
    }
  };

  const staffAssignedSections = useMemo(() => {
    if (!loggedInStaff) return [];

    return parseAssignedSections(
      (loggedInStaff.adviserAssignments || []).map(
        (assignment) => assignment.section,
      ),
    );
  }, [loggedInStaff]);

  const assignedSectionCount = useMemo(() => {
    if (isAdmin) {
      return new Set(
        displayStudentList
          .map((student) => getStudentSectionValue(student))
          .map((section) => String(section || "").trim())
          .filter(Boolean)
          .filter((section) => section.toLowerCase() !== "unassigned"),
      ).size;
    }

    return staffAssignedSections.length;
  }, [displayStudentList, isAdmin, staffAssignedSections]);

  const staffCoversAllSections = useMemo(() => {
    if (isAdmin) return false;

    const availableSections = [
      ...new Set([
        "A",
        "B",
        "C",
        ...(Array.isArray(sections)
          ? sections.map((section) => String(section.id).trim())
          : []),
      ]),
    ];

    return areAllSectionsSelected(staffAssignedSections, availableSections);
  }, [isAdmin, sections, staffAssignedSections]);

  const summaryStats = useMemo(() => {
    const averageGrade =
      displayStudentList.length > 0
        ? (
            displayStudentList.reduce((sum, student) => {
              const grade = student.grade_records?.[0]?.grade;
              return sum + (typeof grade === "number" ? grade : 0);
            }, 0) / displayStudentList.length
          ).toFixed(1)
        : "0.0";

    return [
      {
        label: isAdmin ? "Total students" : "Assigned students",
        value: displayStudentList.length,
      },
      {
        label: isAdmin ? "Sections in use" : "Sections covered",
        value: isAdmin
          ? "All"
          : staffCoversAllSections
            ? "All"
            : assignedSectionCount,
      },
      { label: "Average grade", value: averageGrade },
      {
        label: "Students needing attention",
        value: riskLevelCounts.High + riskLevelCounts.Critical,
      },
    ];
  }, [
    assignedSectionCount,
    displayStudentList,
    isAdmin,
    riskLevelCounts,
    staffCoversAllSections,
  ]);

  const allVisibleGradesSelected =
    filteredStudentGrades.length > 0 &&
    filteredStudentGrades.every((record) => selectedGradeIds.has(record.id));

  return (
    <div className={styles.pageShell}>
      <div className={styles.pageHeaderCard}>
        <div>
          <h1 className={styles.pageTitle}>Student Management</h1>
          <p className={styles.pageSubtitle}>
            {isAdmin
              ? "Review all enrolled learners, manage grade entries, and keep student records organized in one space."
              : "Review assigned learners, manage grade entries, and keep student support tasks organized in one space."}
          </p>
        </div>
        <button
          type="button"
          className={styles.studentAccountImportButton}
          onClick={() => setImportMode("choose")}
        >
          <i className="fas fa-file-import" aria-hidden="true" /> Import
        </button>
      </div>

      {directoryError && (
        <div className={styles.contentCard}>{directoryError}</div>
      )}
      {directoryLoading && (
        <div className={styles.contentCard}>Loading student directory…</div>
      )}
      <div className={styles.summaryGrid}>
        {summaryStats.map((item) => (
          <div key={item.label} className={styles.summaryCard}>
            <div className={styles.summaryValue}>{item.value}</div>
            <div className={styles.summaryLabel}>{item.label}</div>
          </div>
        ))}
      </div>

      {importMode && (
        <div
          className={styles.studentImportOverlay}
          onClick={(event) => {
            if (event.target === event.currentTarget) setImportMode("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setImportMode("");
          }}
        >
          <div
            className={styles.studentImportDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="student-import-title"
          >
            <div className={styles.studentImportDialogHeader}>
              <div>
                <div className={styles.contentCardEyebrow}>Student management</div>
                <h2 id="student-import-title" className={styles.studentImportTitle}>
                  {importMode === "choose"
                    ? "Import student data"
                    : importMode === "accounts"
                      ? "Import student accounts"
                      : "Import student grades"}
                </h2>
                <p className={styles.gradeImportDescription}>
                  {importMode === "choose"
                    ? "Choose the type of file you want to import."
                    : "Upload a CSV or Excel file using the required template and validation rules."}
                </p>
              </div>
              <button
                type="button"
                className={styles.studentImportCloseButton}
                onClick={() => setImportMode("")}
                aria-label="Close import dialog"
              >
                <i className="fas fa-times" aria-hidden="true" />
              </button>
            </div>

            {importMode === "choose" ? (
              <div className={styles.studentImportChoices}>
                {isAdmin && (
                  <button
                    type="button"
                    className={styles.studentImportChoice}
                    onClick={() => setImportMode("accounts")}
                  >
                    <span className={styles.studentImportChoiceIcon}>
                      <i className="fas fa-user-plus" aria-hidden="true" />
                    </span>
                    <span>
                      <strong>Student Account File</strong>
                      <small>
                        Add student profiles from a CSV or Excel file.
                      </small>
                    </span>
                    <i
                      className="fas fa-chevron-right"
                      aria-hidden="true"
                    />
                  </button>
                )}
                <button
                  type="button"
                  className={styles.studentImportChoice}
                  onClick={() => setImportMode("grades")}
                >
                  <span className={styles.studentImportChoiceIcon}>
                    <i className="fas fa-graduation-cap" aria-hidden="true" />
                  </span>
                  <span>
                    <strong>Student Grades</strong>
                    <small>
                      Add grade records for multiple students at once.
                    </small>
                  </span>
                  <i className="fas fa-chevron-right" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.studentImportBackButton}
                  onClick={() => setImportMode("choose")}
                >
                  <i className="fas fa-arrow-left" aria-hidden="true" />{" "}
                  Choose another import
                </button>
                {importMode === "accounts" && isAdmin ? (
                  <StudentAccountUploader
                    onImported={refreshStudentDirectory}
                  />
                ) : null}
                {importMode === "grades" ? <ExcelGradeUploader /> : null}
              </>
            )}
          </div>
        </div>
      )}

      {selectedStudent && (
        <div className={styles.selectedStudentCard}>
          <div>
            <div className={styles.contentCardEyebrow}>Current focus</div>
            <div className={styles.contentCardTitle}>
              {selectedStudent.full_name}
            </div>
            <div className={styles.contentCardMeta}>
              {selectedStudent.student_id} • {selectedStudent.yearLevel} •{" "}
              {selectedStudent.program ||
                selectedStudent.department ||
                "Program pending"}
            </div>
          </div>
          <div className={styles.selectedStudentTag}>
            Latest grade: {selectedStudent.grade_records?.[0]?.grade ?? "N/A"}
          </div>
        </div>
      )}

      <section className={styles.studentDirectoryFilters} aria-label="Filter students">
        <div className={styles.studentDirectoryFiltersHeader}>
          <div>
            <div className={styles.contentCardEyebrow}>Find a student</div>
            <div className={styles.studentDirectoryFiltersTitle}>
              Search and filter directory
            </div>
          </div>
          <button
            type="button"
            className={styles.studentDirectoryClearButton}
            disabled={
              !studentSearch &&
              !studentFilters.yearLevel &&
              !studentFilters.program &&
              !studentFilters.section &&
              !studentFilters.riskLevel
            }
            onClick={() => {
              setStudentSearch("");
              setStudentFilters({
                yearLevel: "",
                program: "",
                section: "",
                riskLevel: "",
              });
            }}
          >
            Clear filters
          </button>
        </div>
        <div className={styles.studentDirectoryFilterGrid}>
          <label className={styles.studentDirectoryFilterField}>
            <span>Search students</span>
            <input
              type="search"
              value={studentSearch}
              placeholder="Name or student ID"
              onChange={(event) => setStudentSearch(event.target.value)}
              aria-label="Search students by name or student ID"
            />
          </label>
          <label className={styles.studentDirectoryFilterField}>
            <span>Year level</span>
            <select
              value={studentFilters.yearLevel}
              onChange={(event) =>
                setStudentFilters((current) => ({
                  ...current,
                  yearLevel: event.target.value,
                }))
              }
            >
              <option value="">All year levels</option>
              {studentFilterOptions.yearLevels.map((yearLevel) => (
                <option key={yearLevel} value={yearLevel}>
                  {yearLevel}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.studentDirectoryFilterField}>
            <span>Program</span>
            <select
              value={studentFilters.program}
              onChange={(event) =>
                setStudentFilters((current) => ({
                  ...current,
                  program: event.target.value,
                }))
              }
            >
              <option value="">All programs</option>
              {studentFilterOptions.programs.map((program) => (
                <option key={program} value={program}>
                  {program}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.studentDirectoryFilterField}>
            <span>Section</span>
            <select
              value={studentFilters.section}
              onChange={(event) =>
                setStudentFilters((current) => ({
                  ...current,
                  section: event.target.value,
                }))
              }
            >
              <option value="">All sections</option>
              {studentFilterOptions.sections.map((section) => (
                <option key={section} value={section}>
                  {section}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.studentDirectoryFilterField}>
            <span>Risk level</span>
            <select
              value={studentFilters.riskLevel}
              onChange={(event) =>
                setStudentFilters((current) => ({
                  ...current,
                  riskLevel: event.target.value,
                }))
              }
            >
              <option value="">All risk levels</option>
              {["Low", "Medium", "High", "Critical"].map((riskLevel) => (
                <option key={riskLevel} value={riskLevel}>
                  {riskLevel}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <div className={styles.contentCard}>
        <div className={styles.contentCardHeader}>
          <div>
            <div className={styles.contentCardEyebrow}>
              {isAdmin ? "Student directory" : "Assigned learners"}
            </div>
            <div className={styles.contentCardTitle}>
              {isAdmin ? "All Students" : "Assigned Students"}
            </div>
          </div>
          <div className={styles.contentCardHint}>
            Showing {studentTotalItems} of {displayStudentList.length} students
          </div>
          <button
            type="button"
            className={styles.studentAccountImportButton}
            onClick={handleStudentExport}
            disabled={filteredStudentRows.length === 0}
          >
            <i className="fas fa-file-export" aria-hidden="true" /> Export
          </button>
        </div>

        <section className={styles.riskOverview} aria-label="Student risk summary">
          <div className={styles.riskOverviewHeader}>
            <div>
              <div className={styles.riskOverviewTitle}>Risk overview</div>
              <div
                className={styles.riskOverviewHint}
                role="status"
                aria-live="polite"
              >
                {riskDataError
                  ? `${riskDataError} (${riskDataResolvedCount} of ${directoryRiskUserIds.length} students checked).`
                  : riskDataLoading
                    ? `Loading the current view first: ${riskDataResolvedCount} of ${directoryRiskUserIds.length} students checked.`
                    : "Select a level to filter the directory"}
              </div>
            </div>
            {riskDataError && (
              <button
                type="button"
                className={styles.studentDirectoryClearButton}
                onClick={() =>
                  setRiskDataRefreshVersion((version) => version + 1)
                }
              >
                Retry
              </button>
            )}
          </div>
          <div className={styles.riskOverviewGrid}>
            {RISK_LEVEL_OPTIONS.map((riskLevel) => {
              const isSelected = studentFilters.riskLevel === riskLevel;
              return (
                <button
                  key={riskLevel}
                  type="button"
                  className={`${styles.riskOverviewCard} ${
                    styles[`riskOverviewCard${riskLevel}`]
                  } ${isSelected ? styles.riskOverviewCardSelected : ""}`}
                  aria-pressed={isSelected}
                  onClick={() =>
                    setStudentFilters((current) => ({
                      ...current,
                      riskLevel:
                        current.riskLevel === riskLevel ? "" : riskLevel,
                    }))
                  }
                >
                  <span className={styles.riskOverviewCardLabel}>
                    <span
                      className={styles.riskOverviewDot}
                      aria-hidden="true"
                    />
                    {riskLevel} risk
                  </span>
                  <span className={styles.riskOverviewCardCount}>
                    {riskDataLoading || riskDataError
                      ? "—"
                      : riskLevelCounts[riskLevel]}
                  </span>
                  <span className={styles.riskOverviewCardCaption}>
                    {riskDataLoading
                      ? `${riskDataResolvedCount}/${directoryRiskUserIds.length} loaded`
                      : riskDataError
                        ? "unavailable"
                        : riskLevelCounts[riskLevel] === 1
                          ? "student"
                          : "students"}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <div
          className={`${commonStyles.tableWrapper} ${styles.studentTableWrapper}`}
          style={{ marginTop: 16 }}
        >
          <table className={`${commonStyles.table} ${styles.studentTable}`}>
            <colgroup>
              <col style={{ width: "5%" }} />
              <col style={{ width: "13%" }} />
              <col style={{ width: "18%" }} />
              <col style={{ width: "16%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "18%" }} />
            </colgroup>
            <thead className={commonStyles.tableHead}>
              <tr>
                <th>#</th>
                <th>Student ID</th>
                <th>Name</th>
                <th>Program</th>
                <th>Section</th>
                <th>Year Level</th>
                <th>Risk level</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {paginatedStudentRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className={styles.studentDirectoryEmpty}>
                    No students match these search and filter criteria.
                  </td>
                </tr>
              ) : (
                paginatedStudentRows.map((row) => (
                  <tr
                    key={row.student_id}
                    className={commonStyles.tableRow}
                    style={{
                      background:
                        row.student_id === effectiveSelectedStudentId
                          ? "#fef2f2"
                          : "transparent",
                      cursor: "pointer",
                    }}
                    onClick={() => setSelectedStudentId(row.student_id)}
                  >
                    <td>{row.rowIndex}</td>
                    <td>{row.student_id}</td>
                    <td>{row.full_name}</td>
                    <td>{row.program || row.department || "—"}</td>
                    <td>{row.sectionName}</td>
                    <td>{row.yearLevel || row.year_level || "—"}</td>
                    <td>
                      <span
                        className={`${styles.riskBadge} ${
                          styles[
                            `risk${String(row.risk_level)
                              .charAt(0)
                              .toUpperCase()}${String(row.risk_level)
                              .slice(1)
                              .toLowerCase()}`
                          ] || ""
                        }`}
                      >
                        {row.risk_level}
                      </span>
                    </td>
                    <td>
                      <div className={styles.tableActionGroup}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openGradeHistoryModal(row.student_id);
                          }}
                          className={styles.tableActionButton}
                          aria-label={`View grade history for ${row.full_name}`}
                          title="View grade history"
                        >
                          <i className="fas fa-eye" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditStudentModal(row.student_id);
                          }}
                          className={styles.tableActionButton}
                          aria-label={`Edit student info for ${row.full_name}`}
                          title="Edit student info"
                        >
                          <i
                            className="fas fa-pen-to-square"
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openGradeModal(row.student_id);
                          }}
                          className={styles.tableActionButton}
                          aria-label={`Add grade for ${row.full_name}`}
                          title="Add grade"
                        >
                          <i className="fas fa-plus" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openPredictionModal(row);
                          }}
                          className={styles.tableActionButton}
                          aria-label={`Generate Python forecast for ${row.full_name}`}
                          title="Predict next-term GWA with Python"
                        >
                          <i className="fas fa-wand-magic-sparkles" aria-hidden="true" />
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              setStudentToDelete(row);
                            }}
                            className={styles.tableActionButton}
                            aria-label={`Delete student ${row.full_name}`}
                            title="Delete student"
                            style={{ color: "#ef4444" }}
                          >
                            <i className="fas fa-trash-can" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <ListPagination
          currentPage={currentPage}
          totalPages={studentTotalPages}
          totalItems={studentTotalItems}
          pageSize={studentPageSize}
          onPageChange={setCurrentPage}
          itemLabel="students"
        />
      </div>

      {predictionStudent && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 1100,
          }}
          onClick={closePredictionModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="student-prediction-title"
            style={{
              width: "min(560px, 100%)",
              background: "#fff",
              borderRadius: 16,
              padding: 24,
              boxShadow: "0 24px 80px rgba(15, 23, 42, 0.16)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className={styles.contentCardHeader}>
              <div>
                <div className={styles.contentCardEyebrow}>Python forecast</div>
                <h2 id="student-prediction-title" style={{ margin: 0 }}>
                  {predictionStudent.full_name}
                </h2>
                <p style={{ margin: "6px 0 0", color: "#64748b" }}>
                  {predictionStudent.student_id} ·{" "}
                  {predictionStudent.program ||
                    predictionStudent.department ||
                    "Program not assigned"}
                </p>
              </div>
              <button
                type="button"
                onClick={closePredictionModal}
                aria-label="Close prediction dialog"
                disabled={predictionStatus === "loading"}
                style={{
                  background: "transparent",
                  border: "none",
                  fontSize: 22,
                  lineHeight: 1,
                  cursor: "pointer",
                  color: "#64748b",
                }}
              >
                ×
              </button>
            </div>

            {predictionStatus === "loading" && (
              <p role="status" style={{ color: "#64748b" }}>
                <i className="fas fa-spinner fa-spin" aria-hidden="true" />{" "}
                Connecting to the Python model and generating forecast…
              </p>
            )}
            {(predictionStatus === "error" ||
              predictionStatus === "empty") && (
              <p
                role={predictionStatus === "error" ? "alert" : "status"}
                style={{ color: predictionStatus === "error" ? "#b91c1c" : "#92400e" }}
              >
                {predictionMessage}
              </p>
            )}
            {predictionStatus === "success" && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: 16,
                  margin: "18px 0",
                }}
              >
                <div style={{ display: "grid", gap: 8 }}>
                  <strong style={{ color: "#475569" }}>Current GPA</strong>
                  <div style={{ fontSize: 24, fontWeight: 700, color: "#0f172a" }}>
                    {predictionsByUserId[predictionStudent.user_id]
                      ?.current_gpa == null
                      ? "—"
                      : Number(
                          predictionsByUserId[predictionStudent.user_id]
                            .current_gpa,
                        ).toFixed(2)}
                  </div>
                </div>
                <div style={{ display: "grid", gap: 8 }}>
                  <strong style={{ color: "#475569" }}>Predicted GPA</strong>
                  <div style={{ fontSize: 24, fontWeight: 700, color: "#0f172a" }}>
                    {Number(
                      predictionsByUserId[predictionStudent.user_id]
                        ?.predicted_gpa,
                    ).toFixed(2)}
                  </div>
                </div>
                <div style={{ display: "grid", alignContent: "start", gap: 8 }}>
                  <strong style={{ color: "#475569" }}>Risk level</strong>
                  <div>
                    <span
                      className={`${styles.riskBadge} ${
                        styles[
                          `risk${String(
                            predictionsByUserId[predictionStudent.user_id]
                              ?.risk_level || "",
                          )
                            .charAt(0)
                            .toUpperCase()}${String(
                            predictionsByUserId[predictionStudent.user_id]
                              ?.risk_level || "",
                          )
                            .slice(1)
                            .toLowerCase()}`
                        ] || ""
                      }`}
                    >
                      {predictionsByUserId[predictionStudent.user_id]
                        ?.risk_level || "Unavailable"}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 10,
                borderTop: "1px solid #e2e8f0",
                paddingTop: 16,
                marginTop: 20,
              }}
            >
              <button
                type="button"
                onClick={closePredictionModal}
                disabled={predictionStatus === "loading"}
                className={styles.tableActionButton}
              >
                Close
              </button>
              <button
                type="button"
                onClick={generatePythonForecast}
                disabled={predictionStatus === "loading"}
                className={styles.studentAccountImportButton}
              >
                {predictionStatus === "loading" ? (
                  <>
                    <i className="fas fa-spinner fa-spin" aria-hidden="true" />{" "}
                    Generating…
                  </>
                ) : predictionStatus === "success" ? (
                  "Generate Again"
                ) : (
                  "Generate Python ML Forecast"
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {isGradeHistoryModalOpen && selectedStudent ? (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 1000,
          }}
          onClick={closeGradeHistoryModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="grade-history-title"
            style={{
              width: "min(900px, 100%)",
              background: "#fff",
              borderRadius: 16,
              padding: 24,
              boxShadow: "0 24px 80px rgba(15, 23, 42, 0.16)",
              maxHeight: "90vh",
              overflowY: "auto",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className={styles.contentCardHeader}>
              <div>
                <div className={styles.contentCardEyebrow}>Grade history</div>
                <h2 id="grade-history-title" style={{ margin: 0 }}>
                  {selectedStudent.full_name}'s Grades
                </h2>
              </div>
              <button
                type="button"
                onClick={closeGradeHistoryModal}
                aria-label="Close grade history"
                style={{
                  background: "transparent",
                  border: "none",
                  fontSize: 22,
                  lineHeight: 1,
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            </div>

            <div
              style={{
                marginTop: 20,
                padding: "10px 12px",
                borderRadius: 8,
                background: "#f8fafc",
                border: "1px solid #e2e8f0",
                fontSize: 12,
                color: "#64748B",
              }}
            >
              {SEMESTER_INFO_TEXT} {SCHOOL_YEAR_INFO_TEXT}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: 12,
                marginTop: 16,
              }}
            >
              <label style={{ display: "grid", gap: 6 }}>
                <span
                  style={{ fontSize: 12, color: "#64748B", fontWeight: 600 }}
                >
                  Filter by school year
                </span>
                <select
                  value={schoolYearFilter}
                  onChange={(event) => setSchoolYearFilter(event.target.value)}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                  }}
                >
                  {schoolYearFilterOptions.map((option) => (
                    <option
                      key={option.value || "all-years"}
                      value={option.value}
                    >
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: "grid", gap: 6 }}>
                <span
                  style={{ fontSize: 12, color: "#64748B", fontWeight: 600 }}
                >
                  Filter by semester
                </span>
                <select
                  value={semesterFilter}
                  onChange={(event) => setSemesterFilter(event.target.value)}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                  }}
                >
                  {SEMESTER_FILTER_OPTIONS.map((option) => (
                    <option key={option.value || "all"} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {filteredStudentGrades.length > 0 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                  marginTop: 16,
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: selectedGradeIds.size > 0 ? "#fff7f7" : "#f8fafc",
                  border: `1px solid ${selectedGradeIds.size > 0 ? "#fecaca" : "#e2e8f0"}`,
                }}
              >
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 13,
                    color: "#334155",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={allVisibleGradesSelected}
                    onChange={toggleAllVisibleGrades}
                    aria-label="Select all visible grade records"
                  />
                  <span>
                    {selectedGradeIds.size > 0
                      ? `${selectedGradeIds.size} record${selectedGradeIds.size === 1 ? "" : "s"} selected`
                      : "Select records to manage"}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={openBulkDeleteModal}
                  disabled={selectedGradeIds.size === 0}
                  style={{
                    padding: "8px 12px",
                    borderRadius: 7,
                    border: "1px solid #fecaca",
                    background:
                      selectedGradeIds.size > 0 ? "#fff1f2" : "#f1f5f9",
                    color: selectedGradeIds.size > 0 ? "#b91c1c" : "#94a3b8",
                    fontWeight: 700,
                    fontSize: 12,
                    cursor:
                      selectedGradeIds.size > 0 ? "pointer" : "not-allowed",
                  }}
                >
                  Delete selected
                </button>
              </div>
            )}

            {gradesLoading ? (
              <p style={{ marginTop: 16 }}>Loading grade history…</p>
            ) : gradesError ? (
              <p style={{ color: "#b91c1c", marginTop: 16 }}>{gradesError}</p>
            ) : filteredStudentGrades.length === 0 ? (
              <p style={{ marginTop: 16 }}>
                No grade history found for these filters.
              </p>
            ) : (
              <div
                className={commonStyles.tableWrapper}
                style={{ marginTop: 16, overflowX: "auto" }}
              >
                <table
                  className={commonStyles.table}
                  style={{ width: "100%", borderCollapse: "collapse" }}
                >
                  <colgroup>
                    <col style={{ width: "4%" }} />
                    <col style={{ width: "9%" }} />
                    <col style={{ width: "15%" }} />
                    <col style={{ width: "9%" }} />
                    <col style={{ width: "7%" }} />
                    <col style={{ width: "6%" }} />
                    <col style={{ width: "5%" }} />
                    <col style={{ width: "5%" }} />
                    <col style={{ width: "6%" }} />
                    <col style={{ width: "10%" }} />
                    <col style={{ width: "9%" }} />
                    <col style={{ width: "15%" }} />
                  </colgroup>
                  <thead className={commonStyles.tableHead}>
                    <tr style={{ borderBottom: "2px solid #e2e8f0" }}>
                      <th style={{ padding: "12px 8px", textAlign: "center" }}>
                        <input
                          type="checkbox"
                          checked={allVisibleGradesSelected}
                          onChange={toggleAllVisibleGrades}
                          aria-label="Select all visible grade records"
                        />
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "left" }}>
                        Code
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "left" }}>
                        Subject
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "center" }}>
                        School Year
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "center" }}>
                        Semester
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "center" }}>
                        Grade
                      </th>
                      <th style={{ padding: "12px 8px", textAlign: "center" }}>
                        Lec
                      </th>
                      <th style={{ padding: "12px 8px", textAlign: "center" }}>
                        Lab
                      </th>
                      <th style={{ padding: "12px 8px", textAlign: "center" }}>
                        Total units
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "left" }}>
                        Remarks
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "center" }}>
                        Date
                      </th>
                      <th style={{ padding: "12px 16px", textAlign: "center" }}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {gradeHistorySections.map((section) => (
                      <Fragment key={section.key}>
                        {section.label ? (
                          <tr>
                            <td
                              colSpan={12}
                              style={{
                                padding: "10px 16px",
                                background: "#f8fafc",
                                borderTop: "1px solid #e2e8f0",
                                borderBottom: "1px solid #e2e8f0",
                                color: "#800000",
                                fontSize: 12,
                                fontWeight: 700,
                                letterSpacing: "0.04em",
                                textTransform: "uppercase",
                              }}
                            >
                              {section.label}
                              <span
                                style={{
                                  marginLeft: 8,
                                  color: "#64748b",
                                  fontWeight: 600,
                                  textTransform: "none",
                                  letterSpacing: 0,
                                }}
                              >
                                ({section.records.length}{" "}
                                {section.records.length === 1
                                  ? "subject"
                                  : "subjects"}
                                )
                              </span>
                            </td>
                          </tr>
                        ) : null}
                        {section.records.map((record) => (
                          <tr
                            key={record.id}
                            className={commonStyles.tableRow}
                            style={{ borderBottom: "1px solid #f1f5f9" }}
                          >
                            <td
                              style={{
                                padding: "12px 8px",
                                textAlign: "center",
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedGradeIds.has(record.id)}
                                onChange={() => toggleGradeSelection(record.id)}
                                aria-label={`Select ${record.subject_name}`}
                              />
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "left",
                                fontWeight: "700",
                              }}
                            >
                              {record.subject_code || "—"}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "left",
                                fontWeight: "600",
                              }}
                            >
                              {record.subject_name}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "center",
                              }}
                            >
                              {formatSchoolYear(
                                getSchoolYearFromRecord(record),
                              )}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "center",
                              }}
                            >
                              {formatSemesterCode(record.semester)}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "center",
                                fontVariantNumeric: "tabular-nums",
                                color: isAlertGrade(record.grade)
                                  ? "#dc2626"
                                  : undefined,
                                fontWeight: isAlertGrade(record.grade)
                                  ? 700
                                  : undefined,
                              }}
                            >
                              {record.grade}
                            </td>
                            <td
                              style={{
                                padding: "12px 8px",
                                textAlign: "center",
                                fontVariantNumeric: "tabular-nums",
                              }}
                            >
                              {gradeUnitsById.get(record.id)
                                ? formatUnits(
                                    gradeUnitsById.get(record.id).lecture,
                                  )
                                : "—"}
                            </td>
                            <td
                              style={{
                                padding: "12px 8px",
                                textAlign: "center",
                                fontVariantNumeric: "tabular-nums",
                              }}
                            >
                              {gradeUnitsById.get(record.id)
                                ? formatUnits(gradeUnitsById.get(record.id).lab)
                                : "—"}
                            </td>
                            <td
                              style={{
                                padding: "12px 8px",
                                textAlign: "center",
                                fontVariantNumeric: "tabular-nums",
                                fontWeight: 700,
                              }}
                            >
                              {gradeUnitsById.get(record.id)
                                ? formatUnits(
                                    gradeUnitsById.get(record.id).total,
                                  )
                                : "—"}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "left",
                                color: isAlertRemark(record.remarks)
                                  ? "#dc2626"
                                  : undefined,
                                fontWeight: isAlertRemark(record.remarks)
                                  ? 700
                                  : undefined,
                              }}
                            >
                              {record.remarks || "-"}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "center",
                              }}
                            >
                              {new Date(record.created_at).toLocaleDateString()}
                            </td>
                            <td
                              style={{
                                padding: "12px 16px",
                                textAlign: "center",
                              }}
                            >
                              <div className={styles.tableActionGroup}>
                                <button
                                  type="button"
                                  className={styles.tableActionButton}
                                  onClick={() => openEditGradeModal(record)}
                                  title="Edit grade"
                                  aria-label={`Edit grade for ${record.subject_name}`}
                                >
                                  <i
                                    className="fas fa-pen-to-square"
                                    aria-hidden="true"
                                  />
                                </button>
                                <button
                                  type="button"
                                  className={styles.tableActionButton}
                                  onClick={() => openDeleteGradeModal(record)}
                                  title="Delete grade"
                                  aria-label={`Delete grade for ${record.subject_name}`}
                                  style={{ color: "#ef4444" }}
                                >
                                  <i
                                    className="fas fa-trash-can"
                                    aria-hidden="true"
                                  />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {isGradeModalOpen && selectedStudent ? (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 1000,
          }}
          onClick={closeGradeModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-grade-title"
            style={{
              background: "#ffffff",
              borderRadius: "16px",
              width: "min(1200px, 100%)",
              padding: "24px",
              boxShadow:
                "0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
              border: "1px solid #e2e8f0",
              maxHeight: "90vh",
              overflowY: "auto",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: "24px",
                paddingBottom: "16px",
                borderBottom: "1px solid #f1f5f9",
              }}
            >
              <div
                style={{ display: "flex", alignItems: "center", gap: "12px" }}
              >
                <div
                  style={{
                    width: "42px",
                    height: "42px",
                    borderRadius: "10px",
                    backgroundColor: "#fdf2f2",
                    color: "#8b0000",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "1.1rem",
                  }}
                >
                  <i className="fas fa-clipboard-list" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="add-grade-title"
                    style={{
                      margin: 0,
                      fontSize: "1.2rem",
                      fontWeight: "700",
                      color: "#0f172a",
                    }}
                  >
                    Add Grades
                  </h2>
                  <p
                    style={{
                      margin: "4px 0 0",
                      color: "#64748b",
                      fontSize: "0.85rem",
                    }}
                  >
                    Add one or more subject grades for{" "}
                    {selectedStudent.full_name} in the same school year and
                    semester.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeGradeModal}
                aria-label="Close add grade"
                style={{
                  background: "transparent",
                  border: "none",
                  fontSize: "20px",
                  color: "#94a3b8",
                  cursor: "pointer",
                  padding: "4px",
                  lineHeight: 1,
                  borderRadius: "6px",
                }}
                onMouseOver={(e) => (e.currentTarget.style.color = "#0f172a")}
                onMouseOut={(e) => (e.currentTarget.style.color = "#94a3b8")}
              >
                ×
              </button>
            </div>

            <div style={{ display: "grid", gap: "18px" }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
                  gap: "12px",
                }}
              >
                <div style={{ display: "grid", gap: "6px" }}>
                  <label style={modalFieldLabelStyle}>Year Level</label>
                  <select
                    value={gradeBatch.yearLevel}
                    onChange={(e) =>
                      handleGradeBatchMetaChange("yearLevel", e.target.value)
                    }
                    disabled={isSavingGrade}
                    style={modalFieldInputStyle}
                  >
                    <option value="">Select year level</option>
                    {YEAR_LEVEL_OPTIONS.map((yearLevel) => (
                      <option key={yearLevel} value={yearLevel}>
                        {yearLevel}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ display: "grid", gap: "6px" }}>
                  <label style={modalFieldLabelStyle}>School Year</label>
                  <select
                    value={gradeBatch.schoolYear}
                    onChange={(e) =>
                      handleGradeBatchMetaChange("schoolYear", e.target.value)
                    }
                    style={modalFieldInputStyle}
                  >
                    {schoolYearFormOptions.map((year) => (
                      <option key={year} value={year}>
                        SY {year}
                      </option>
                    ))}
                  </select>
                </div>

                <div style={{ display: "grid", gap: "6px" }}>
                  <label style={modalFieldLabelStyle}>Semester</label>
                  <select
                    value={gradeBatch.semester}
                    onChange={(e) =>
                      handleGradeBatchMetaChange("semester", e.target.value)
                    }
                    style={modalFieldInputStyle}
                  >
                    {SEMESTER_FORM_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                {SCHOOL_YEAR_INFO_TEXT} {SEMESTER_INFO_TEXT}{" "}
                {GRADE_INPUT_HELP_TEXT}
              </p>

              <div style={{ display: "grid", gap: "10px", minWidth: 0 }}>
                <div
                  style={{
                    display: "grid",
                    justifyItems: "center",
                    gap: "3px",
                    padding: "2px 0 6px",
                    color: "#0f172a",
                    textTransform: "uppercase",
                    fontWeight: 700,
                  }}
                >
                  <span>{gradeBatch.yearLevel || "Select year level"}</span>
                  <span
                    style={{
                      fontSize: "0.82rem",
                      fontStyle: "italic",
                      fontWeight: 600,
                      textTransform: "none",
                    }}
                  >
                    {SEMESTER_FORM_OPTIONS.find(
                      (option) => option.value === gradeBatch.semester,
                    )?.label || ""}
                  </span>
                </div>

                <label style={{ ...modalFieldLabelStyle, margin: 0 }}>
                  Curriculum subjects ({eligibleGradeSubjects.length})
                </label>
                <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                  Showing {gradeBatch.yearLevel || "the selected year level"}{" "}
                  subjects for {selectedStudent.program || selectedStudent.department},
                  {` SY ${gradeBatch.schoolYear} · `}
                  {SEMESTER_FORM_OPTIONS.find(
                    (option) => option.value === gradeBatch.semester,
                  )?.label}
                  . Enter grades and optional remarks in the table. Existing
                  grades are prefilled; changes update the existing record.
                </p>

                {eligibleSubjectsLoading ? (
                  <p role="status" style={{ margin: 0, color: "#64748b" }}>
                    Loading subjects from the published curriculum…
                  </p>
                ) : null}
                {eligibleSubjectsError ? (
                  <p role="alert" style={{ margin: 0, color: "#b91c1c" }}>
                    {eligibleSubjectsError}
                  </p>
                ) : null}
                {!eligibleSubjectsLoading &&
                !eligibleSubjectsError &&
                eligibleGradeSubjects.length === 0 ? (
                  <p role="status" style={{ margin: 0, color: "#b91c1c" }}>
                    {!gradeBatch.yearLevel
                      ? "Select the year level for the selected school year to load the matching curriculum."
                      : "No published subjects were found for this student's selected year level and semester. Check that the student's program is assigned correctly and that its curriculum is published."}
                  </p>
                ) : null}

                {!eligibleSubjectsLoading && !eligibleSubjectsError ? (
                  <div style={{ overflowX: "auto", border: "1px solid #64748b" }}>
                    <table
                      style={{
                        borderCollapse: "collapse",
                        width: "100%",
                        minWidth: "900px",
                        fontSize: "0.78rem",
                        color: "#0f172a",
                      }}
                    >
                      <thead>
                        <tr style={{ backgroundColor: "#f8fafc" }}>
                          {["Grade", "Code", "Description", "Prereq"].map(
                            (heading) => (
                              <th
                                key={heading}
                                rowSpan={2}
                                scope="col"
                                style={{
                                  border: "1px solid #64748b",
                                  padding: "8px 6px",
                                  textAlign: "center",
                                }}
                              >
                                {heading}
                              </th>
                            ),
                          )}
                          <th
                            colSpan={3}
                            scope="colgroup"
                            style={{
                              border: "1px solid #64748b",
                              padding: "6px",
                              textAlign: "center",
                            }}
                          >
                            Units
                          </th>
                          <th
                            rowSpan={2}
                            scope="col"
                            style={{
                              border: "1px solid #64748b",
                              padding: "8px 6px",
                              textAlign: "center",
                            }}
                          >
                            Remarks
                          </th>
                        </tr>
                        <tr style={{ backgroundColor: "#f8fafc" }}>
                          {["Lec", "Lab", "Total"].map((heading) => (
                            <th
                              key={heading}
                              scope="col"
                              style={{
                                border: "1px solid #64748b",
                                padding: "6px",
                                textAlign: "center",
                              }}
                            >
                              {heading}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {gradeBatch.rows.map((row) => (
                          <tr key={row.id}>
                            <td
                              style={{
                                border: "1px solid #64748b",
                                padding: "5px",
                                minWidth: "120px",
                              }}
                            >
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`Grade for ${row.subjectCode}`}
                                placeholder={
                                  row.existingGrade
                                    ? `Recorded: ${row.existingGrade.grade}`
                                    : "Enter grade"
                                }
                                value={row.grade}
                                disabled={isSavingGrade}
                                onChange={(e) =>
                                  handleGradeRowChange(
                                    row.id,
                                    "grade",
                                    e.target.value,
                                  )
                                }
                                style={{
                                  ...modalFieldInputStyle,
                                  padding: "0.45rem",
                                  fontSize: "0.78rem",
                                }}
                              />
                            </td>
                            <td
                              style={{
                                border: "1px solid #64748b",
                                padding: "7px",
                                textAlign: "center",
                                fontWeight: 600,
                                whiteSpace: "nowrap",
                              }}
                            >
                              {row.subjectCode}
                            </td>
                            <td
                              style={{
                                border: "1px solid #64748b",
                                padding: "7px",
                                minWidth: "180px",
                              }}
                            >
                              {row.subject}
                            </td>
                            <td
                              style={{
                                border: "1px solid #64748b",
                                padding: "7px",
                                textAlign: "center",
                                minWidth: "90px",
                              }}
                            >
                              {row.prerequisites || "---"}
                            </td>
                            {[row.lec, row.lab, getCourseTotalUnits(row)].map(
                              (units, index) => (
                                <td
                                  key={`${row.id}-units-${index}`}
                                  style={{
                                    border: "1px solid #64748b",
                                    padding: "7px",
                                    textAlign: "center",
                                  }}
                                >
                                  {units}
                                </td>
                              ),
                            )}
                            <td
                              style={{
                                border: "1px solid #64748b",
                                padding: "5px",
                                minWidth: "130px",
                              }}
                            >
                              <input
                                type="text"
                                aria-label={`Remarks for ${row.subjectCode}`}
                                placeholder="Optional notes"
                                value={row.remarks}
                                disabled={isSavingGrade}
                                onChange={(e) =>
                                  handleGradeRowChange(
                                    row.id,
                                    "remarks",
                                    e.target.value,
                                  )
                                }
                                style={{
                                  ...modalFieldInputStyle,
                                  padding: "0.45rem",
                                  fontSize: "0.78rem",
                                }}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>

              <div
                style={{
                  display: "flex",
                  gap: "12px",
                  justifyContent: "flex-end",
                  marginTop: "12px",
                  paddingTop: "16px",
                  borderTop: "1px solid #f1f5f9",
                }}
              >
                <button
                  type="button"
                  onClick={closeGradeModal}
                  style={{
                    padding: "0.55rem 1.1rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    color: "#475569",
                    fontWeight: "600",
                    fontSize: "0.875rem",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                  onMouseOver={(e) =>
                    (e.currentTarget.style.backgroundColor = "#f8fafc")
                  }
                  onMouseOut={(e) =>
                    (e.currentTarget.style.backgroundColor = "#ffffff")
                  }
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleAddGrade}
                  disabled={
                    isSavingGrade ||
                    eligibleSubjectsLoading ||
                    Boolean(eligibleSubjectsError) ||
                    !gradeBatch.yearLevel ||
                    pendingGradeCount === 0
                  }
                  style={{
                    padding: "0.55rem 1.25rem",
                    borderRadius: "8px",
                    border: "none",
                    background: "#8b0000",
                    color: "#ffffff",
                    fontWeight: "600",
                    fontSize: "0.875rem",
                    cursor:
                      isSavingGrade ||
                      eligibleSubjectsLoading ||
                      !gradeBatch.yearLevel ||
                      pendingGradeCount === 0
                        ? "not-allowed"
                        : "pointer",
                    opacity:
                      isSavingGrade ||
                      eligibleSubjectsLoading ||
                      !gradeBatch.yearLevel ||
                      pendingGradeCount === 0
                        ? 0.75
                        : 1,
                    boxShadow: "0 2px 4px rgba(139, 0, 0, 0.15)",
                    transition: "all 0.15s ease",
                  }}
                  onMouseOver={(e) => {
                    if (!isSavingGrade) {
                      e.currentTarget.style.backgroundColor = "#700000";
                    }
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.backgroundColor = "#8b0000";
                  }}
                >
                  {isSavingGrade
                    ? "Saving..."
                    : pendingGradeCount > 1
                      ? `Save ${pendingGradeCount} Grades`
                      : "Save Grade"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {editingGradeRecord && selectedStudent ? (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 1100,
          }}
          onClick={closeEditGradeModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-grade-title"
            style={{
              background: "#ffffff",
              borderRadius: "16px",
              width: "min(560px, 100%)",
              padding: "28px",
              boxShadow:
                "0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
              border: "1px solid #e2e8f0",
              maxHeight: "90vh",
              overflowY: "auto",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: "24px",
                paddingBottom: "16px",
                borderBottom: "1px solid #f1f5f9",
              }}
            >
              <div
                style={{ display: "flex", alignItems: "center", gap: "12px" }}
              >
                <div
                  style={{
                    width: "42px",
                    height: "42px",
                    borderRadius: "10px",
                    backgroundColor: "#fdf2f2",
                    color: "#8b0000",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "1.1rem",
                  }}
                >
                  <i className="fas fa-pen-to-square" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="edit-grade-title"
                    style={{
                      margin: 0,
                      fontSize: "1.2rem",
                      fontWeight: "700",
                      color: "#0f172a",
                    }}
                  >
                    Edit Grade
                  </h2>
                  <p
                    style={{
                      margin: "4px 0 0",
                      color: "#64748b",
                      fontSize: "0.85rem",
                    }}
                  >
                    Update the grade record for {selectedStudent.full_name}.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeEditGradeModal}
                aria-label="Close edit grade"
                style={{
                  background: "transparent",
                  border: "none",
                  fontSize: "20px",
                  color: "#94a3b8",
                  cursor: "pointer",
                  padding: "4px",
                  lineHeight: 1,
                  borderRadius: "6px",
                }}
                onMouseOver={(e) => (e.currentTarget.style.color = "#0f172a")}
                onMouseOut={(e) => (e.currentTarget.style.color = "#94a3b8")}
              >
                ×
              </button>
            </div>

            <div style={{ display: "grid", gap: "18px" }}>
              <div style={{ display: "grid", gap: "6px" }}>
                <label style={modalFieldLabelStyle}>Subject Code</label>
                <input
                  type="text"
                  placeholder="e.g., CE 101"
                  value={editGradeForm.subjectCode}
                  onChange={(e) =>
                    handleEditGradeChange("subjectCode", e.target.value)
                  }
                  style={modalFieldInputStyle}
                />
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label style={modalFieldLabelStyle}>Subject Description</label>
                <input
                  type="text"
                  placeholder="e.g., Introduction to Civil Engineering"
                  value={editGradeForm.subject}
                  onChange={(e) =>
                    handleEditGradeChange("subject", e.target.value)
                  }
                  style={modalFieldInputStyle}
                />
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label style={modalFieldLabelStyle}>School Year</label>
                <select
                  value={editGradeForm.schoolYear}
                  onChange={(e) =>
                    handleEditGradeChange("schoolYear", e.target.value)
                  }
                  style={modalFieldInputStyle}
                >
                  {schoolYearFormOptions.map((year) => (
                    <option key={year} value={year}>
                      SY {year}
                    </option>
                  ))}
                </select>
                <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                  {SCHOOL_YEAR_INFO_TEXT}
                </p>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label style={modalFieldLabelStyle}>Semester</label>
                <select
                  value={editGradeForm.semester}
                  onChange={(e) =>
                    handleEditGradeChange("semester", e.target.value)
                  }
                  style={modalFieldInputStyle}
                >
                  {SEMESTER_FORM_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                  {SEMESTER_INFO_TEXT}
                </p>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label style={modalFieldLabelStyle}>Grade</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g., 1.25 or INC"
                  value={editGradeForm.grade}
                  onChange={(e) =>
                    handleEditGradeChange("grade", e.target.value)
                  }
                  style={modalFieldInputStyle}
                />
                <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                  {GRADE_INPUT_HELP_TEXT}
                </p>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label style={modalFieldLabelStyle}>Remarks</label>
                <input
                  type="text"
                  value={editGradeForm.remarks}
                  readOnly
                  style={{
                    ...modalFieldInputStyle,
                    backgroundColor: "#f8fafc",
                    color: "#334155",
                    cursor: "default",
                  }}
                />
                <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                  Auto-set from grade: 3 and below = Pass, INC stays INC, AW/UW stay as withdrawal statuses, 5 = Fail.
                </p>
              </div>

              <div
                style={{
                  display: "flex",
                  gap: "12px",
                  justifyContent: "flex-end",
                  marginTop: "12px",
                  paddingTop: "16px",
                  borderTop: "1px solid #f1f5f9",
                }}
              >
                <button
                  type="button"
                  onClick={closeEditGradeModal}
                  style={{
                    padding: "0.55rem 1.1rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    color: "#475569",
                    fontWeight: "600",
                    fontSize: "0.875rem",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                  onMouseOver={(e) =>
                    (e.currentTarget.style.backgroundColor = "#f8fafc")
                  }
                  onMouseOut={(e) =>
                    (e.currentTarget.style.backgroundColor = "#ffffff")
                  }
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleUpdateGrade}
                  disabled={isSavingEditGrade}
                  style={{
                    padding: "0.55rem 1.25rem",
                    borderRadius: "8px",
                    border: "none",
                    background: "#8b0000",
                    color: "#ffffff",
                    fontWeight: "600",
                    fontSize: "0.875rem",
                    cursor: isSavingEditGrade ? "not-allowed" : "pointer",
                    opacity: isSavingEditGrade ? 0.75 : 1,
                    boxShadow: "0 2px 4px rgba(139, 0, 0, 0.15)",
                    transition: "all 0.15s ease",
                  }}
                  onMouseOver={(e) => {
                    if (!isSavingEditGrade) {
                      e.currentTarget.style.backgroundColor = "#700000";
                    }
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.backgroundColor = "#8b0000";
                  }}
                >
                  {isSavingEditGrade ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {deletingGradeRecord ? (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 1100,
          }}
          onClick={closeDeleteGradeModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-grade-title"
            style={{
              width: "min(440px, 100%)",
              background: "#fff",
              borderRadius: 16,
              padding: 24,
              boxShadow: "0 24px 80px rgba(15, 23, 42, 0.16)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <h2
              id="delete-grade-title"
              style={{
                margin: "0 0 12px",
                color: "#800000",
                fontSize: "1.25rem",
                fontWeight: 700,
              }}
            >
              {deletingGradeRecord.bulk
                ? "Delete Grade Records"
                : "Delete Grade Record"}
            </h2>
            <p
              style={{
                margin: "0 0 24px 0",
                color: "#475569",
                fontSize: "1.05rem",
                lineHeight: 1.5,
              }}
            >
              {deletingGradeRecord.bulk ? (
                <>
                  Are you sure you want to permanently delete{" "}
                  <strong>
                    {deletingGradeRecord.count} selected grade records
                  </strong>
                  ? This action cannot be undone.
                </>
              ) : (
                <>
                  Are you sure you want to permanently delete the grade for{" "}
                  <strong>
                    {deletingGradeRecord.subject_code
                      ? `${deletingGradeRecord.subject_code} — ${deletingGradeRecord.subject_name}`
                      : deletingGradeRecord.subject_name}
                  </strong>
                  {deletingGradeRecord.grade != null
                    ? ` (${deletingGradeRecord.grade})`
                    : ""}
                  ? This action cannot be undone.
                </>
              )}
            </p>
            <div
              style={{
                display: "flex",
                gap: 12,
                alignItems: "center",
                width: "100%",
              }}
            >
              <button
                type="button"
                onClick={handleDeleteGrade}
                disabled={isDeletingGrade}
                style={{
                  flex: 1,
                  padding: "10px 16px",
                  borderRadius: 6,
                  border: "none",
                  background: "#800000",
                  color: "#ffffff",
                  fontWeight: 600,
                  fontSize: "0.95rem",
                  cursor: isDeletingGrade ? "not-allowed" : "pointer",
                  textAlign: "center",
                  opacity: isDeletingGrade ? 0.7 : 1,
                  transition: "background-color 0.15s ease",
                }}
                onMouseOver={(e) => {
                  if (!isDeletingGrade)
                    e.currentTarget.style.backgroundColor = "#600000";
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.backgroundColor = "#800000";
                }}
              >
                {isDeletingGrade
                  ? "Deleting..."
                  : deletingGradeRecord.bulk
                    ? "Yes, Delete Records"
                    : "Yes, Delete"}
              </button>
              <button
                type="button"
                onClick={closeDeleteGradeModal}
                disabled={isDeletingGrade}
                style={{
                  flex: 1,
                  padding: "10px 16px",
                  borderRadius: 6,
                  border: "none",
                  background: "#cccccc",
                  color: "#1e293b",
                  fontWeight: 600,
                  fontSize: "0.95rem",
                  cursor: isDeletingGrade ? "not-allowed" : "pointer",
                  textAlign: "center",
                  transition: "background-color 0.15s ease",
                }}
                onMouseOver={(e) => {
                  if (!isDeletingGrade)
                    e.currentTarget.style.backgroundColor = "#b8b8b8";
                }}
                onMouseOut={(e) => {
                  e.currentTarget.style.backgroundColor = "#cccccc";
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isEditStudentModalOpen && selectedStudent ? (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.55)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            zIndex: 1000,
          }}
          onClick={closeEditStudentModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-student-title"
            style={{
              background: "#ffffff",
              borderRadius: "16px",
              width: "min(560px, 100%)",
              padding: "28px",
              boxShadow:
                "0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
              border: "1px solid #e2e8f0",
              maxHeight: "90vh",
              overflowY: "auto",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                marginBottom: "24px",
                paddingBottom: "16px",
                borderBottom: "1px solid #f1f5f9",
              }}
            >
              <div
                style={{ display: "flex", alignItems: "center", gap: "12px" }}
              >
                <div
                  style={{
                    width: "42px",
                    height: "42px",
                    borderRadius: "10px",
                    backgroundColor: "#fdf2f2",
                    color: "#8b0000",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "1.1rem",
                  }}
                >
                  <i className="fas fa-user-pen" aria-hidden="true" />
                </div>
                <div>
                  <h2
                    id="edit-student-title"
                    style={{
                      margin: 0,
                      fontSize: "1.2rem",
                      fontWeight: "700",
                      color: "#0f172a",
                    }}
                  >
                    Edit Student Info
                  </h2>
                  <p
                    style={{
                      margin: "4px 0 0",
                      color: "#64748b",
                      fontSize: "0.85rem",
                    }}
                  >
                    Update profile details for {selectedStudent.full_name}.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeEditStudentModal}
                aria-label="Close edit student info"
                style={{
                  background: "transparent",
                  border: "none",
                  fontSize: "20px",
                  color: "#94a3b8",
                  cursor: "pointer",
                  padding: "4px",
                  lineHeight: 1,
                  borderRadius: "6px",
                }}
                onMouseOver={(e) => (e.currentTarget.style.color = "#0f172a")}
                onMouseOut={(e) => (e.currentTarget.style.color = "#94a3b8")}
              >
                ×
              </button>
            </div>

            <div style={{ display: "grid", gap: "18px" }}>
              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Student ID
                </label>
                <input
                  type="text"
                  value={studentInfoForm.student_id}
                  onChange={(e) =>
                    handleStudentInfoChange("student_id", e.target.value)
                  }
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Department
                </label>
                <input
                  type="text"
                  value={studentInfoForm.department}
                  onChange={(e) =>
                    handleStudentInfoChange("department", e.target.value)
                  }
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Program
                </label>
                <select
                  value={studentInfoForm.program}
                  onChange={(e) =>
                    handleStudentInfoChange("program", e.target.value)
                  }
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                  }}
                >
                  {programNames.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                  {studentInfoForm.program &&
                  !programNames.includes(studentInfoForm.program) ? (
                    <option value={studentInfoForm.program}>
                      {studentInfoForm.program}
                    </option>
                  ) : null}
                </select>
                <p style={{ margin: 0, fontSize: "0.8rem", color: "#64748b" }}>
                  Choose which engineering program this student belongs to.
                </p>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Section
                </label>
                <input
                  type="text"
                  value={studentInfoForm.section}
                  onChange={(e) =>
                    handleStudentInfoChange("section", e.target.value)
                  }
                  placeholder="e.g., A"
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                    boxSizing: "border-box",
                  }}
                />
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Year Level
                </label>
                <select
                  value={studentInfoForm.year_level}
                  onChange={(e) =>
                    handleStudentInfoChange("year_level", e.target.value)
                  }
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                  }}
                >
                  {YEAR_LEVEL_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Current School Year
                </label>
                <select
                  value={studentInfoForm.school_year}
                  onChange={(e) =>
                    handleStudentInfoChange("school_year", e.target.value)
                  }
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                  }}
                >
                  <option value="">Select a school year</option>
                  {[...new Set([
                    ...buildSchoolYearOptions(),
                    studentInfoForm.school_year,
                  ])]
                    .filter(Boolean)
                    .map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                </select>
              </div>

              <div style={{ display: "grid", gap: "6px" }}>
                <label
                  style={{
                    fontSize: "0.825rem",
                    color: "#334155",
                    fontWeight: "600",
                  }}
                >
                  Risk Level
                </label>
                <select
                  value={studentInfoForm.risk_level}
                  onChange={(e) =>
                    handleStudentInfoChange("risk_level", e.target.value)
                  }
                  style={{
                    padding: "0.65rem 0.85rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    fontSize: "0.9rem",
                    color: "#0f172a",
                    backgroundColor: "#ffffff",
                    outline: "none",
                    width: "100%",
                  }}
                >
                  {RISK_LEVEL_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div
                style={{
                  display: "flex",
                  gap: "12px",
                  justifyContent: "flex-end",
                  marginTop: "12px",
                  paddingTop: "16px",
                  borderTop: "1px solid #f1f5f9",
                }}
              >
                <button
                  type="button"
                  onClick={closeEditStudentModal}
                  style={{
                    padding: "0.55rem 1.1rem",
                    borderRadius: "8px",
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    color: "#475569",
                    fontWeight: "600",
                    fontSize: "0.875rem",
                    cursor: "pointer",
                    transition: "all 0.15s ease",
                  }}
                  onMouseOver={(e) =>
                    (e.currentTarget.style.backgroundColor = "#f8fafc")
                  }
                  onMouseOut={(e) =>
                    (e.currentTarget.style.backgroundColor = "#ffffff")
                  }
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveStudentInfo}
                  disabled={isSavingStudentInfo}
                  style={{
                    padding: "0.55rem 1.25rem",
                    borderRadius: "8px",
                    border: "none",
                    background: "#8b0000",
                    color: "#ffffff",
                    fontWeight: "600",
                    fontSize: "0.875rem",
                    cursor: isSavingStudentInfo ? "not-allowed" : "pointer",
                    opacity: isSavingStudentInfo ? 0.75 : 1,
                    boxShadow: "0 2px 4px rgba(139, 0, 0, 0.15)",
                    transition: "all 0.15s ease",
                  }}
                  onMouseOver={(e) => {
                    if (!isSavingStudentInfo) {
                      e.currentTarget.style.backgroundColor = "#700000";
                    }
                  }}
                  onMouseOut={(e) => {
                    e.currentTarget.style.backgroundColor = "#8b0000";
                  }}
                >
                  {isSavingStudentInfo ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      <ConfirmModal
        open={Boolean(studentToDelete)}
        title="Delete student account?"
        description={`This permanently deletes ${studentToDelete?.full_name || "this student"} from the student directory and database. This action cannot be undone.`}
        confirmText={isDeletingStudent ? "Deleting…" : "Delete student"}
        cancelText="Cancel"
        onCancel={() => {
          if (!isDeletingStudent) setStudentToDelete(null);
        }}
        onConfirm={handleDeleteStudent}
      />
    </div>
  );
};

export default StudentManagementPage;
