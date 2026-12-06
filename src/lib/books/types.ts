export interface BookRecord {
  id: string;
  userId: string;
  title: string;
  author: string;
  metadata: string;
  originalFilename: string;
  storedFilename: string;
  fileSize: number;
  startPage: number;
  endPage: number;
  durationDays: number;
  startDate: string;
  studyMinutes: number;
  postingTime: string;
  timezone: string;
  currentPage: number;
  status: 'draft' | 'processing' | 'ready' | 'paused';
  extractionStatus: 'pending' | 'processing' | 'completed' | 'needs_review' | 'failed';
  extractionMessage: string;
  extractionProgress?: { completedPages: number; totalPages: number };
  totalPdfPages?: number;
  markdownUpdatedAt?: number;
  extractedAssetCount?: number;
  sectionsPerDay?: number;
  postingTimes?: string[];
  autoPublish?: boolean;
  automationStatus?: 'queued' | 'processing' | 'ready' | 'needs_review' | 'failed';
  automationAttempts?: number;
  automationRetryAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface BookConcept {
  title: string;
  concept: string;
  estimatedMinutes: number;
}

export type CanonicalLessonDeliveryStatus =
  | 'pending'
  | 'generating'
  | 'ready'
  | 'sending'
  | 'delivered'
  | 'failed';

export interface BookAssignmentRecord {
  id: string;
  userId: string;
  bookId: string;
  dayNumber: number;
  sectionNumber?: number;
  postingTime?: string;
  scheduledDate: string;
  startPdfPage: number;
  endPdfPage: number;
  concepts: BookConcept[];
  estimatedMinutes: number;
  rationale: string;
  status: 'draft' | 'approved' | 'completed' | 'superseded';
  deliveryStatus?:
    | 'pending'
    | 'generating'
    | 'ready'
    | 'scheduled'
    | 'sending'
    | 'sent'
    | 'delivered'
    | 'failed'
    | 'cancelled'
    | 'overdue';
  deliveryState?: CanonicalLessonDeliveryStatus;
  scheduledDeliveryAt?: number | null;
  hasContent?: boolean;
  retryCount?: number;
  nextRetryAt?: number | null;
  telegramMessageIds?: number[];
  deliveryUncertain?: boolean;
  lastDeliveryError?: string;
  deliveredAt?: number;
  studyNotes?: BookStudyNotes;
  learningPackage?: BookLearningPackage;
  updatedAt: number;
}

export type QuizQuestionCategory =
  | 'knowledge_recall'
  | 'conceptual_understanding'
  | 'root_cause_analysis'
  | 'personal_reflection'
  | 'practical_application'
  | 'situational_scenarios'
  | 'critical_thinking'
  | 'integration';

export type QuizQuestionFormat =
  | 'multiple_choice'
  | 'open_ended'
  | 'scenario_based'
  | 'comparison'
  | 'case_study'
  | 'decision_making'
  | 'reflection';

export interface QuizQuestionItem {
  id: string;
  question: string;
  category?: QuizQuestionCategory;
  format?: QuizQuestionFormat;
  options: string[];
  correctOptionIndex: number;
  explanation: string;
  sampleAnswer?: string;
  authorPrinciple?: string;
  interpretation?: string;
  conceptTested?: string;
  difficulty: 'easy' | 'medium' | 'hard';
  sourcePdfPages: number[];
}

export interface LearningPackageRealLifeExample {
  title: string;
  situation: string;
  connection: string;
  sourceTitle: string;
  sourceUrl: string;
  attribution: string;
  kind?: 'source' | 'external' | 'illustrative';
  sourcePdfPages?: number[];
  lesson?: string;
  sourceDisclosure?: string;
}

export interface BookLearningQuote {
  text: string;
  pdfPage: number;
}

export interface PreviousStudyUnitConnection {
  previousAssignmentId: string | null;
  previousTitle: string | null;
  previousPdfPages?: [number, number] | null;
  explanation: string;
}

export interface BookLearningPackage {
  bookId: string;
  assignmentId: string;
  startPdfPage: number;
  endPdfPage: number;
  /** Hash of every extracted source page used to generate this package. */
  sourceFingerprint?: string;
  summary: string;
  keyConcepts: string[];
  definitions?: Array<{ term: string; explanation: string; pdfPage: number }>;
  previousUnitConnection?: PreviousStudyUnitConnection;
  quotes?: BookLearningQuote[];
  realLifeExamples: LearningPackageRealLifeExample[];
  quiz: QuizQuestionItem[];
  status: {
    summary: 'success' | 'failed' | 'pending';
    examples: 'success' | 'failed' | 'pending';
    quiz: 'success' | 'failed' | 'pending';
    error?: string;
  };
  createdAt: number;
  updatedAt: number;
}

export interface BookStudyNotes {
  summary: string;
  keyConcepts: string[];
  definitions: Array<{ term: string; explanation: string; pdfPage: number }>;
  example: { situation: string; conceptInAction: string; lesson: string; sourceDisclosure: string; kind?: 'source' | 'illustrative'; pdfPage?: number };
  questions: Array<{ question: string; answer: string; pdfPages: number[] }>;
  notes: string;
  generatedByModel: string;
  generatedAt: number;
}

export interface BookExtractionAsset {
  assetPath: string;
  mimeType: string;
  byteSize: number;
  data?: Buffer;
}

export interface BookMarkdownDocument {
  bookId: string;
  markdown: string;
  bookJson?: Record<string, unknown>;
  manifest?: Record<string, unknown>;
  assetPaths: string[];
  updatedAt: number;
}

export interface BookPageRecord {
  bookId: string;
  pdfPage: number;
  text: string;
  charCount?: number;
  method: 'markdown' | 'native' | 'ocr' | 'hybrid' | 'empty';
  confidence: number | null;
  warnings: string[];
  requiresReview: boolean;
  reviewedByUser?: boolean;
  headings?: string[];
  assetPaths?: string[];
  visualPreview?: { filename: string; mimeType: 'image/jpeg'; width: number; height: number };
  updatedAt: number;
}

export function defaultPostingTimes(sectionsPerDay: number, fallbackTime = '08:00'): string[] {
  if (sectionsPerDay <= 1) return [fallbackTime || '08:00'];
  if (sectionsPerDay === 2) return ['09:00', '18:00'];
  if (sectionsPerDay === 3) return ['08:00', '13:00', '19:00'];
  if (sectionsPerDay === 4) return ['08:00', '12:00', '16:00', '20:00'];
  const times: string[] = [];
  const startHour = 8;
  const endHour = 20;
  const step = (endHour - startHour) / (sectionsPerDay - 1);
  for (let i = 0; i < sectionsPerDay; i++) {
    const h = Math.round(startHour + i * step);
    times.push(`${String(h).padStart(2, '0')}:00`);
  }
  return times;
}
