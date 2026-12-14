export const DEFAULT_STUDY_TIMEZONE = 'Asia/Dhaka'

export const DEFAULT_STUDY_PREFERENCES = {
  timezone: DEFAULT_STUDY_TIMEZONE,
  dailyAvailableMinutes: 120,
  breakMinutes: 10,
  preferredWindows: [{ start: '18:00', end: '22:00' }],
  examMilestones: [],
  language: 'en-US',
  reminderEnabled: true,
}

export const STUDY_TASK_TYPES = ['lesson', 'assignment', 'revision', 'custom']
export const STUDY_TASK_STATUSES = ['pending', 'in_progress', 'completed', 'missed', 'paused']
export const STUDY_SESSION_STATUSES = ['active', 'paused', 'completed', 'cancelled']
export const ACTIVE_STUDY_SESSION_STATUSES = ['active', 'paused']
export const AI_CONVERSATION_TYPES = ['general_assistant', 'study_planning', 'course_tutor', 'backlog_assistance']
export const WEAK_TOPIC_EVIDENCE = ['self_reported', 'missed_task', 'incomplete_lesson', 'assignment', 'attendance']
export const STUDY_LANGUAGES = ['en-US', 'bn-BD']

export const CONTEXT_LIMITS = {
  listings: 12,
  lessonsPerListing: 40,
  modulesPerListing: 20,
  assignments: 40,
  liveSessions: 20,
  attendanceRecords: 40,
  studyTasks: 40,
  studyPlans: 14,
  studySessions: 20,
  weakTopics: 30,
  examMilestones: 20,
}

export const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
