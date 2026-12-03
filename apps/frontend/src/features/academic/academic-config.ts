import { z } from 'zod'
import { institutionSettingsSchema } from '../dashboard/campus-settings.schema'

export const base = '/workspace/academic'
export const academicPath = (suffix: string) => `academic/${suffix}`
export const choice = z.object({ id: z.number(), name: z.string(), code: z.string() })
export const allocation = z.object({
  semester: z.number(), subjectId: z.number(), category: z.enum(['core', 'elective']),
  name: z.string().optional(), code: z.string().optional(), credits: z.number().optional(),
})
const academicRecord = choice.extend({
  version: z.number(), status: z.string(), updatedAt: z.number(), createdAt: z.number(),
  allocations: z.array(allocation).optional(), semesterNames: z.array(z.string()).optional(),
}).catchall(z.unknown())
export type AcademicRecord = z.infer<typeof academicRecord>
export type Allocation = z.infer<typeof allocation>

export const directory = z.object({ institutionId: z.number(), items: z.array(academicRecord), total: z.number() })
export const choices = z.object({ institutionId: z.number(), items: z.array(choice), total: z.number().optional() })
export const detail = z.object({ institutionId: z.number(), record: academicRecord, labels: z.record(z.string(), z.string()) })
const calendarItem = z.object({ name: z.string(), start: z.string(), end: z.string(), category: z.string() })
export const calendar = z.object({ institutionId: z.number(), workingDays: z.array(z.string()), items: z.array(calendarItem) })
export const periods = z.object({
  institutionId: z.number(), version: z.number(), today: z.string(), workingDays: z.array(z.string()),
  academic: institutionSettingsSchema.shape.settings.shape.academic,
})
const count = z.object({ total: z.number(), active: z.number() })
const distribution = z.array(z.object({ label: z.string(), count: z.number() }))
export const overview = z.object({
  institutionId: z.number(), currentYear: z.string().nullable(),
  stats: z.object({ programs: count, subjects: count, batches: count, sections: count }),
  distributions: z.object({ programs: distribution, subjects: distribution }),
  events: z.array(calendarItem),
})

export type Kind = 'degrees' | 'programs' | 'subjects' | 'regulations' | 'curricula' | 'batches' | 'sections' | 'events'
export type Field = {
  key: string
  label: string
  type: 'text' | 'number' | 'date' | 'textarea' | 'lines' | 'select' | 'reference' | 'year'
  options?: string[]
  source?: Kind | 'department-choices'
  min?: number
  max?: number
}

const numeric = (key: string, label: string, min: number, max: number): Field => ({ key, label, type: 'number', min, max })
const reference = (key: string, label: string, source: Field['source']): Field => ({ key, label, type: 'reference', source })
const select = (key: string, label: string, options: string[]): Field => ({ key, label, type: 'select', options })
const date = (key: string, label: string): Field => ({ key, label, type: 'date' })
const description: Field = { key: 'description', label: 'Description', type: 'textarea' }
const year = (label: string): Field => ({ key: 'yearStart', label, type: 'year' })

export const resources: Record<Kind, { title: string; singular: string; fields: Field[] }> = {
  degrees: { title: 'Degrees', singular: 'degree', fields: [
    select('level', 'Qualification level', ['certificate', 'diploma', 'undergraduate', 'postgraduate', 'doctoral']),
  ] },
  programs: { title: 'Programs', singular: 'program', fields: [
    reference('degreeId', 'Degree', 'degrees'), reference('departmentId', 'Department', 'department-choices'),
    numeric('durationMonths', 'Duration in months', 1, 144), numeric('semesterCount', 'Number of semesters', 1, 24),
    { key: 'semesterNames', label: 'Semester names', type: 'lines' }, description,
  ] },
  subjects: { title: 'Subjects', singular: 'subject', fields: [
    reference('departmentId', 'Owning department', 'department-choices'),
    select('category', 'Classification', ['theory', 'practical', 'laboratory', 'elective']),
    numeric('credits', 'Credits', 0, 60), numeric('lectureHours', 'Lecture hours', 0, 500),
    numeric('tutorialHours', 'Tutorial hours', 0, 500), numeric('practicalHours', 'Practical hours', 0, 500), description,
  ] },
  regulations: { title: 'Regulations', singular: 'regulation', fields: [year('Effective academic year'), description] },
  curricula: { title: 'Curriculum versions', singular: 'curriculum version', fields: [
    reference('programId', 'Program', 'programs'), reference('regulationId', 'Regulation', 'regulations'),
    numeric('revision', 'Revision number', 1, 9999), numeric('requiredCredits', 'Required credits', 1, 1000),
  ] },
  batches: { title: 'Batches', singular: 'batch', fields: [
    reference('programId', 'Program', 'programs'), reference('curriculumId', 'Published curriculum', 'curricula'),
    year('Admission year'), numeric('graduationYear', 'Expected graduation year', 1900, 2300),
  ] },
  sections: { title: 'Sections', singular: 'section', fields: [
    reference('batchId', 'Admission batch', 'batches'), numeric('capacity', 'Capacity', 1, 10000),
  ] },
  events: { title: 'Calendar events', singular: 'calendar event', fields: [
    select('category', 'Category', ['academic', 'examination']), date('start', 'Start date'), date('end', 'End date'),
  ] },
}

export const groups: { path: string; label: string; kinds: Kind[] }[] = [
  { path: '', label: 'Overview', kinds: [] },
  { path: 'programs', label: 'Degrees and Programs', kinds: ['degrees', 'programs'] },
  { path: 'periods', label: 'Academic Years and Terms', kinds: [] },
  { path: 'curriculum', label: 'Regulations and Curriculum', kinds: ['regulations', 'curricula'] },
  { path: 'subjects', label: 'Subjects', kinds: ['subjects'] },
  { path: 'batches', label: 'Batches and Sections', kinds: ['batches', 'sections'] },
  { path: 'calendar', label: 'Academic Calendar', kinds: ['events'] },
]

export const scopedKinds: readonly Kind[] = ['programs', 'subjects', 'curricula', 'batches', 'sections']
