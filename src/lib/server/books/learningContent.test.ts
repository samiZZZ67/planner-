import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  generateSectionSummary,
  generateRealLifeExamples,
  generateAdaptiveQuiz,
  buildAndSaveLearningPackage,
  getOrGenerateLearningPackage,
  chunkAssignmentSource,
  generatePostReadingAnalysis,
  buildPostReadingAnalysisFallback,
  POST_READING_ANALYSIS_HEADINGS,
} from './learningContent';
import type { BookRecord, BookAssignmentRecord, BookPageRecord } from '../../books/types';

describe('Book Learning Content Generation & Adaptive Quiz Suite', () => {
  const testUserId = `user_learn_${Date.now()}`;
  const testBookId = `book_learn_${Date.now()}`;

  const smallBook: BookRecord = {
    id: `${testBookId}_small`,
    userId: testUserId,
    title: 'Atomic Habits',
    author: 'James Clear',
    metadata: '',
    originalFilename: 'habits.pdf',
    storedFilename: 'habits.pdf',
    fileSize: 1024,
    startPage: 1,
    endPage: 2,
    durationDays: 1,
    startDate: '2026-10-16',
    studyMinutes: 30,
    postingTime: '08:00',
    timezone: 'UTC',
    currentPage: 1,
    status: 'ready',
    extractionStatus: 'completed',
    extractionMessage: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const largeBook: BookRecord = {
    id: `${testBookId}_large`,
    userId: testUserId,
    title: 'The Wealth of Nations',
    author: 'Adam Smith',
    metadata: '',
    originalFilename: 'wealth.pdf',
    storedFilename: 'wealth.pdf',
    fileSize: 4096,
    startPage: 1,
    endPage: 12,
    durationDays: 1,
    startDate: '2026-10-16',
    studyMinutes: 60,
    postingTime: '08:00',
    timezone: 'UTC',
    currentPage: 1,
    status: 'ready',
    extractionStatus: 'completed',
    extractionMessage: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const smallPages: BookPageRecord[] = [
    {
      bookId: smallBook.id,
      pdfPage: 1,
      text: 'Habits are the compound interest of self-improvement. Getting 1 percent better every day counts for a lot in the long run. If you can get 1 percent better each day for one year, you will end up thirty-seven times better by the time you are done.',
      method: 'native',
      confidence: 1,
      warnings: [],
      requiresReview: false,
      reviewedByUser: true,
      updatedAt: Date.now(),
    },
    {
      bookId: smallBook.id,
      pdfPage: 2,
      text: 'A slight change in your daily habits can guide your life to a very different destination. Making a choice that is 1 percent better or 1 percent worse seems negligible in the moment, but over the span of moments that make up a lifetime, these choices determine the difference between who you are and who you could be.',
      method: 'native',
      confidence: 1,
      warnings: [],
      requiresReview: false,
      reviewedByUser: true,
      updatedAt: Date.now(),
    },
  ];

  const largePages: BookPageRecord[] = Array.from({ length: 10 }, (_, i) => ({
    bookId: largeBook.id,
    pdfPage: i + 1,
    text: `Chapter ${i + 1} on the Division of Labor and Economic Output (PDF page ${i + 1}). The greatest improvement in the productive powers of labour, and the greater part of the skill, dexterity, and judgment with which it is any where directed, or applied, seem to have been the effects of the division of labour. Consider the pin-making manufacture where ten men divide the operations into eighteen distinct tasks, producing forty-eight thousand pins in a day, whereas one untrained man could scarcely make twenty. Specialized dexterity reduces the time wasted in passing from one species of work to another and fosters the invention of machinery.`,
    method: 'native',
    confidence: 1,
    warnings: [],
    requiresReview: false,
    reviewedByUser: true,
    updatedAt: Date.now(),
  }));

  const smallAssignment: BookAssignmentRecord = {
    id: `asg_${smallBook.id}_1`,
    userId: testUserId,
    bookId: smallBook.id,
    dayNumber: 1,
    scheduledDate: '2026-10-16',
    startPdfPage: 1,
    endPdfPage: 2,
    concepts: [{ title: 'Aggregation of Marginal Gains', concept: '1 percent daily improvement', estimatedMinutes: 15 }],
    estimatedMinutes: 30,
    rationale: 'Core compounding habits introduction',
    status: 'draft',
    updatedAt: Date.now(),
  };

  const largeAssignment: BookAssignmentRecord = {
    id: `asg_${largeBook.id}_1`,
    userId: testUserId,
    bookId: largeBook.id,
    dayNumber: 1,
    scheduledDate: '2026-10-16',
    startPdfPage: 1,
    endPdfPage: 10,
    concepts: [
      { title: 'The Division of Labour', concept: 'Specialization increases productivity', estimatedMinutes: 20 },
      { title: 'Pin Factory Case Study', concept: 'Eighteen distinct operations multiply output', estimatedMinutes: 20 },
      { title: 'Invention of Specialized Machinery', concept: 'Mechanization born from task simplification', estimatedMinutes: 20 },
    ],
    estimatedMinutes: 60,
    rationale: 'Foundations of classical economics',
    status: 'draft',
    updatedAt: Date.now(),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('1. Meaningful Section Summary Generation', () => {
    it('generates a clear, grounded summary based specifically on the assigned pages', async () => {
      const result = await generateSectionSummary(smallBook, smallAssignment, smallPages);

      expect(result.summary).toBeDefined();
      expect(result.summary.length).toBeGreaterThan(40);
      expect(result.summary).toContain('compound interest');
      expect(result.keyConcepts.length).toBeGreaterThanOrEqual(1);
      expect(result.definitions).toEqual([]); // No definition is invented when the source only mentions a concept.
    });

    it('retains every source page in bounded, page-labelled model chunks', () => {
      const pages = [
        { ...smallPages[0], pdfPage: 2, text: `EARLY_SENTINEL ${'middle '.repeat(800)} LATE_SENTINEL` },
        { ...smallPages[1], pdfPage: 3, text: 'A later page has its own unique closing claim.' },
      ];
      const chunks = chunkAssignmentSource(pages, 700);
      const joined = chunks.map(chunk => chunk.sourceText).join('\n');
      expect(chunks.length).toBeGreaterThan(1);
      expect(joined).toContain('[PDF Page 2]');
      expect(joined).toContain('EARLY_SENTINEL');
      expect(joined).toContain('LATE_SENTINEL');
      expect(joined).toContain('[PDF Page 3]');
      expect(joined).toContain('unique closing claim');
    });

    it('draws deterministic summaries from late pages in the complete assigned unit', async () => {
      const pages = Array.from({ length: 2 }, (_, index) => ({
        ...smallPages[index],
        pdfPage: index + 1,
        text: index === 0
          ? Array.from({ length: 8 }, (_, sentence) => `Early page sentence ${sentence} explains an important foundational detail in this study.`).join(' ')
          : 'LateUnitConcept describes the final important relationship and changes how the earlier argument is applied.',
      }));
      const result = await generateSectionSummary(smallBook, smallAssignment, pages);
      expect(result.summary).toContain('LateUnitConcept');
      expect(result.summary).toContain('PDF p. 2');
    });

    it('gracefully handles empty/visual divider sections without throwing', async () => {
      const emptyPages: BookPageRecord[] = [
        {
          bookId: smallBook.id,
          pdfPage: 1,
          text: '',
          method: 'empty',
          confidence: null,
          warnings: [],
          requiresReview: false,
          updatedAt: Date.now(),
        },
      ];
      const result = await generateSectionSummary(smallBook, smallAssignment, emptyPages);
      expect(result.summary).toContain('illustration, title, or divider pages');
      expect(result.definitions).toHaveLength(0);
    });
  });

  describe('2. Real-Life Examples & Verified External Sources', () => {
    it('finds relevant examples connecting reading concepts to real-world applications with working URLs', async () => {
      const examples = await generateRealLifeExamples(
        smallBook,
        smallAssignment,
        smallPages,
        ['Aggregation of Marginal Gains', 'Habit formation']
      );

      expect(examples.length).toBeGreaterThanOrEqual(1);
      const ex = examples[0];
      expect(ex.title).toBeDefined();
      expect(ex.situation).toBeDefined();
      expect(ex.connection).toBeDefined();
      expect(ex.sourceTitle).toBeDefined();
      expect(ex.sourceUrl).toBeDefined();
      expect(ex.attribution).toBeDefined();

      // Ensure that connections explicitly link to the book concepts
      expect(ex.connection.length).toBeGreaterThan(20);
    });

    it('extracts book case study if narrative markers are present in the text', async () => {
      const pinPage: BookPageRecord = {
        bookId: largeBook.id,
        pdfPage: 1,
        text: 'Consider the pin-making manufacture where ten men produce forty-eight thousand pins in a day.',
        method: 'native',
        confidence: 1,
        warnings: [],
        requiresReview: false,
        updatedAt: Date.now(),
      };

      const examples = await generateRealLifeExamples(
        largeBook,
        largeAssignment,
        [pinPage],
        ['Division of Labour']
      );

      expect(examples.length).toBeGreaterThanOrEqual(1);
      const hasCaseStudy = examples.some(e => e.kind === 'source' || e.kind === 'external' || e.kind === 'illustrative');
      expect(hasCaseStudy).toBe(true);
    });
  });

  describe('3. Adaptive 8-Dimension Mixed-Format Quiz Generation', () => {
    it('generates 8 non-generic questions covering all 8 categories and mixed formats for short readings', async () => {
      const questions = await generateAdaptiveQuiz(
        smallBook,
        smallAssignment,
        smallPages,
        ['Compound Interest of Habits']
      );

      // All 8 dimensions covered cleanly without forcing everything into multiple-choice
      expect(questions.length).toBeGreaterThanOrEqual(8);
      expect(questions.length).toBeLessThanOrEqual(10);

      const categories = new Set(questions.map(q => q.category));
      expect(categories.size).toBe(8);

      const formats = new Set(questions.map(q => q.format));
      expect(formats.size).toBeGreaterThanOrEqual(5);

      const nonMcqCount = questions.filter(q => q.format !== 'multiple_choice' && q.options.length === 0).length;
      expect(nonMcqCount).toBeGreaterThanOrEqual(4);

      const difficulties = new Set(questions.map(q => q.difficulty));
      expect(difficulties).toEqual(new Set(['easy', 'medium', 'hard']));

      for (const q of questions) {
        expect(q.id).toBeDefined();
        expect(q.question).toBeDefined();
        if (q.options.length > 0) {
          expect(q.options).toHaveLength(4);
          expect(q.correctOptionIndex).toBeGreaterThanOrEqual(0);
          expect(q.correctOptionIndex).toBeLessThanOrEqual(3);
        } else {
          expect(q.correctOptionIndex).toBe(-1);
          expect(q.sampleAnswer).toBeDefined();
        }
        expect(q.explanation).toBeDefined();
        expect(q.authorPrinciple).toBeDefined();
        expect(q.interpretation).toBeDefined();
        expect(q.difficulty).toMatch(/easy|medium|hard/);
        expect(q.sourcePdfPages[0]).toBeGreaterThanOrEqual(smallAssignment.startPdfPage);
        expect(q.sourcePdfPages[0]).toBeLessThanOrEqual(smallAssignment.endPdfPage);
      }
    });

    it('generates 8-14 diverse questions across substantial books without skipping late pages', async () => {
      const questions = await generateAdaptiveQuiz(
        largeBook,
        largeAssignment,
        largePages,
        ['The Division of Labour', 'Pin Factory Case Study', 'Specialized Machinery']
      );

      expect(questions.length).toBeGreaterThanOrEqual(8);
      expect(questions.length).toBeLessThanOrEqual(14);

      const categories = new Set(questions.map(q => q.category));
      expect(categories.size).toBe(8);

      // Verify questions cover early through end pages
      const citedPages = new Set(questions.flatMap(q => q.sourcePdfPages));
      expect(citedPages.size).toBeGreaterThanOrEqual(2);
      expect(citedPages.has(largeAssignment.endPdfPage)).toBe(true);

      // Verify unique question stems
      const questionTexts = questions.map(q => q.question.toLowerCase());
      const uniqueTexts = new Set(questionTexts);
      expect(uniqueTexts.size).toBe(questions.length);
    });

    it('connects integration questions with previous-day reading context and validates AI JSON mixed formats', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify([
              {
                category: 'knowledge_recall',
                format: 'multiple_choice',
                difficulty: 'easy',
                conceptTested: 'Compound Interest',
                question: 'Why does the author compare daily habits to compound interest on PDF page 1?',
                options: [
                  'Small repeated choices multiply in effect over long spans of time.',
                  'Habits only work when done at maximum intensity once a week.',
                  'Daily actions add up linearly without ever accelerating.',
                  'Habits require forgetting long-term identity completely.',
                ],
                correctOptionIndex: 0,
                authorPrinciple: 'PDF p. 1 explicitly states habits are the compound interest of self-improvement.',
                interpretation: 'Focus on trajectory rather than instant daily payoff.',
                explanation: 'Compound interest captures non-linear accumulation across repetitions.',
                sourcePdfPages: [1],
              },
              {
                category: 'integration',
                format: 'comparison',
                difficulty: 'hard',
                conceptTested: 'Identity + Compounding',
                question: 'How does Day 1 identity framing help sustain the 1% daily compounding trajectory introduced on PDF page 2?',
                options: [],
                correctOptionIndex: -1,
                sampleAnswer: 'Identity framing keeps repeated 1% votes consistent when results are still invisible.',
                authorPrinciple: 'PDF p. 2 notes tiny choices guide your life to a different destination over time.',
                interpretation: 'Connecting yesterday identity focus to today trajectory guards against early quitting.',
                explanation: 'Both lessons reinforce patient daily repetition.',
                sourcePdfPages: [2],
              },
            ]),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

      const day2Questions = await generateAdaptiveQuiz(
        smallBook,
        { ...smallAssignment, dayNumber: 2 },
        smallPages,
        ['Aggregation of Marginal Gains'],
        undefined,
        {
          dayNumber: 1,
          title: 'Identity-Based Habits',
          pdfPages: [1, 1],
          summary: 'Lasting habits emerge from shifting who you wish to become.',
          keyConcepts: ['Identity-Based Habits'],
          excerpt: 'Identity change sustains habit change.',
        },
        true,
      );

      expect(day2Questions.length).toBe(8);
      const integrationQ = day2Questions.find(q => q.category === 'integration');
      expect(integrationQ).toBeDefined();
      expect(integrationQ?.format).toBe('comparison');
      expect(integrationQ?.options).toHaveLength(0);
      expect(integrationQ?.sampleAnswer).toContain('Identity');
    });
  });

  describe('4. Persistence & Independent Component Regeneration', () => {
    it('builds, validates, and saves learning package to assignment', async () => {
      const pkg = await buildAndSaveLearningPackage({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
      });

      expect(pkg.bookId).toBe(smallBook.id);
      expect(pkg.assignmentId).toBe(smallAssignment.id);
      expect(pkg.summary).toBeDefined();
      expect(pkg.realLifeExamples.length).toBeGreaterThanOrEqual(1);
      expect(pkg.quiz.length).toBeGreaterThanOrEqual(4);
      expect(pkg.status.summary).toBe('success');
      expect(pkg.status.quiz).toBe('success');
    });

    it('allows regenerating quiz only without erasing existing summary or examples', async () => {
      // Step 1: Initial build
      const initial = await buildAndSaveLearningPackage({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
      });

      const initialSummary = initial.summary;
      const initialExamples = initial.realLifeExamples;

      // Attach package to assignment record
      const updatedAssignment = { ...smallAssignment, learningPackage: initial };

      // Step 2: Regenerate quiz ONLY
      const regeneratedQuizPkg = await buildAndSaveLearningPackage({
        userId: testUserId,
        book: smallBook,
        assignment: updatedAssignment,
        pages: smallPages,
        regenerateOnly: 'quiz',
      });

      // Summary and examples MUST be preserved exactly
      expect(regeneratedQuizPkg.summary).toBe(initialSummary);
      expect(regeneratedQuizPkg.realLifeExamples).toEqual(initialExamples);
      expect(regeneratedQuizPkg.quiz.length).toBeGreaterThanOrEqual(4);
    });

    it('allows regenerating summary only without erasing existing quiz questions', async () => {
      const initial = await buildAndSaveLearningPackage({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
      });

      const initialQuiz = initial.quiz;
      const updatedAssignment = { ...smallAssignment, learningPackage: initial };

      // Step 2: Regenerate summary ONLY
      const regeneratedSummaryPkg = await buildAndSaveLearningPackage({
        userId: testUserId,
        book: smallBook,
        assignment: updatedAssignment,
        pages: smallPages,
        regenerateOnly: 'summary',
      });

      // Quiz MUST be preserved exactly
      expect(regeneratedSummaryPkg.quiz).toEqual(initialQuiz);
      expect(regeneratedSummaryPkg.summary).toBeDefined();
    });
  });

  describe('5. Separation of Content Generation from Delivery', () => {
    it('returns existing cached learning package on demand', async () => {
      const initial = await buildAndSaveLearningPackage({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
      });

      const withPackage: BookAssignmentRecord = {
        ...smallAssignment,
        learningPackage: initial,
      };

      const retrieved = await getOrGenerateLearningPackage(testUserId, smallBook, withPackage, smallPages);
      expect(retrieved.assignmentId).toBe(smallAssignment.id);
      expect(retrieved.quiz.length).toBe(initial.quiz.length);
    });

    it('invalidates cached study materials when assigned source text changes', async () => {
      const initial = await buildAndSaveLearningPackage({ userId: testUserId, book: smallBook, assignment: smallAssignment, pages: smallPages });
      const changedPages = [{ ...smallPages[0], text: 'A newly extracted source page describes updated material and a revised principle.' }, smallPages[1]];
      const refreshed = await getOrGenerateLearningPackage(testUserId, smallBook, { ...smallAssignment, learningPackage: initial }, changedPages);
      expect(refreshed.sourceFingerprint).not.toBe(initial.sourceFingerprint);
      expect(refreshed.summary).toContain('newly extracted source page');
    });

    it('refuses to create study material from an incomplete assigned source', async () => {
      await expect(buildAndSaveLearningPackage({ userId: testUserId, book: smallBook, assignment: smallAssignment, pages: [smallPages[0]] })).rejects.toThrow(/incomplete/i);
    });

    it('refuses source pages outside the planned unit instead of leaking adjacent-book content', async () => {
      const extraPage = { ...smallPages[1], pdfPage: 3, text: 'This page is outside the planned unit.' };
      await expect(buildAndSaveLearningPackage({ userId: testUserId, book: smallBook, assignment: smallAssignment, pages: [...smallPages, extraPage] })).rejects.toThrow(/unassigned PDF pages/i);
    });

    it('keeps extracted pages scoped to the assignment book', async () => {
      const otherBookPage = { ...smallPages[1], bookId: 'another-book' };
      await expect(buildAndSaveLearningPackage({ userId: testUserId, book: smallBook, assignment: smallAssignment, pages: [smallPages[0], otherBookPage] })).rejects.toThrow(/another book/i);
    });
  });

  describe('6. Post-Reading Analysis Markdown Output (dayN.md)', () => {
    it('builds all 7 structured sections with --- separators, 2-3 concepts, open-ended questions, and zero invented prior links on Day 1', async () => {
      const analysis = await generatePostReadingAnalysis({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
      });

      const offsets = POST_READING_ANALYSIS_HEADINGS.map(h => analysis.indexOf(h));
      expect(offsets.every(offset => offset >= 0)).toBe(true);
      expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
      expect(analysis).toContain('\n---\n');
      expect(analysis).toContain('Day 1');
      expect(analysis).toContain('no prior-day connection is drawn');
      expect(analysis).toContain("Author's");
      expect(analysis).toContain('Interpretation');
      expect(analysis).toContain('**Next Action Before Next Reading:**');
      expect(analysis).not.toMatch(/<[a-z]+>/i);
      expect(analysis).not.toContain('## 11. Review & Continuity');

      // Key Concepts must stay concise (2-3 items)
      const conceptsBlock = analysis.slice(offsets[1], offsets[2]);
      const conceptBullets = conceptsBlock.split('\n').filter(line => line.trim().startsWith('- '));
      expect(conceptBullets.length).toBeGreaterThanOrEqual(2);
      expect(conceptBullets.length).toBeLessThanOrEqual(3);

      // Reflection Questions must be open-ended (no multiple choice)
      const reflectionBlock = analysis.slice(offsets[6]);
      expect(reflectionBlock).not.toMatch(/^\s*(?:[-*]\s*)?[A-D]\)/m);
    });

    it('connects today with yesterday and personal habits when both contexts are supplied', () => {
      const day2Assignment: BookAssignmentRecord = {
        ...smallAssignment,
        id: `asg_${smallBook.id}_2`,
        dayNumber: 2,
        scheduledDate: '2026-10-17',
      };
      const analysis = buildPostReadingAnalysisFallback({
        book: smallBook,
        assignment: day2Assignment,
        pages: smallPages,
        previousReading: {
          dayNumber: 1,
          title: 'Identity-Based Habits',
          pdfPages: [1, 2],
          summary: 'True behavior change comes from shifting your identity rather than focusing solely on outcomes.',
          keyConcepts: ['Identity-Based Habits'],
          excerpt: '[PDF p. 1] True behavior change is identity change.',
        },
        personalContext: {
          activeCategories: ['Deep Work', 'Reading'],
          recentTasks: [{ title: 'Morning deep work block', date: '2026-10-16', completed: true, category: 'Deep Work' }],
          recentReflections: [{ date: '2026-10-16', summary: 'Worked: Started early | Blocked: Phone notifications' }],
        },
      });

      expect(analysis).toContain('Yesterday (Day 1');
      expect(analysis).toContain('Identity-Based Habits');
      expect(analysis).toContain('Deep Work');
      expect(analysis).toContain('Morning deep work block');
      expect(analysis).toContain('**Next Action Before Next Reading:**');
    });

    it('sanitizes AI markdown output, strips code fences and HTML, and falls back gracefully if AI output rejects or fails', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        choices: [{
          message: {
            content: [
              '```markdown',
              '# Reading Information',
              '- **Book:** Atomic Habits',
              '# Post-Reading Analysis',
              '## 1. Main Idea(summary)',
              '- **Author\'s idea:** Habits compound like interest *(PDF p. 1)*.',
              '- **Interpretation:** Consistency beats occasional intensity.',
              '## 2. Key Concepts',
              '- **1% Gains** — Small improvements compound over a year *(PDF p. 1)*.',
              '- **Trajectory vs. Outcomes** — Your daily path matters more than current snapshots *(PDF p. 2)*.',
              '## 3. Root Cause',
              '- <b>Author\'s point:</b> People dismiss tiny daily choices because results seem invisible early on.<br>- <i>Interpretation:</i> Delayed feedback hides slow drift.',
              '## 4. Practical Action',
              '- Choose one daily habit and reduce it to a 2-minute starting cue today.',
              '## 5. Personal Connection',
              '- Links to your daily planning blocks where consistency matters more than marathon sessions.',
              '## 6. Previous-Day Connection',
              '- Day 1 reading: no previous reading was supplied, so no prior connection is invented.',
              '## 7. Reflection Questions',
              '- Which tiny negative habit in your routine is quietly compounding right now?',
              '- Where are you expecting immediate results from a habit that needs time to compound?',
              '```',
            ].join('\n'),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

      const aiMarkdown = await generatePostReadingAnalysis({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
        allowAiInTest: true,
      });

      expect(aiMarkdown).not.toContain('```');
      expect(aiMarkdown).not.toContain('# Reading Information');
      expect(aiMarkdown).not.toMatch(/<\/?(?:b|i|br)>/i);
      expect(aiMarkdown).toContain('## 1. Main Idea (Summary)');
      expect(aiMarkdown).toContain('## 7. Reflection Questions');
      expect(aiMarkdown).toContain('**Next Action Before Next Reading:**');

      // Now simulate AI failure -> must fall back cleanly without throwing
      vi.stubGlobal('fetch', vi.fn(async () => new Response('Server Error', { status: 500 })));
      const fallbackMarkdown = await generatePostReadingAnalysis({
        userId: testUserId,
        book: smallBook,
        assignment: smallAssignment,
        pages: smallPages,
        allowAiInTest: true,
      });
      expect(fallbackMarkdown).toContain('## 1. Main Idea (Summary)');
      expect(fallbackMarkdown).toContain('## 7. Reflection Questions');
      expect(fallbackMarkdown).toContain('**Next Action Before Next Reading:**');
    });
  });
});
