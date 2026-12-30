import { planningCourse } from './planningCourse';
import { buyingCourse } from './buyingCourse';
import { bookCourse } from './bookCourse';
import { bomExcelCourse } from './bomExcelCourse';
import { kanbanCourse } from './kanbanCourse';
import { procedureCourse } from './procedureCourse';
import { documentCourse } from './documentCourse';
import { linkedLibraryCourse } from './linkedLibraryCourse';
import { checksCourse } from './checksCourse';
import { trainingCourse } from './trainingCourse';
import { trainingRecordsCourse } from './trainingRecordsCourse';
import { learnerCourse } from './learnerCourse';
import { stationAuthorCourse } from './stationAuthorCourse';
import { revisionCourse } from './revisionCourse';

const lessons = [
  planningCourse,
  buyingCourse,
  bookCourse,
  bomExcelCourse,
  kanbanCourse,
  procedureCourse,
  documentCourse,
  linkedLibraryCourse,
  checksCourse,
  trainingCourse,
  trainingRecordsCourse,
  learnerCourse,
  stationAuthorCourse,
  revisionCourse,
];
export const courses = lessons.map(({ guide }) => guide);
export const courseCaptions = Object.fromEntries<readonly string[]>(
  lessons.map(({ guide, cues }) => [guide.id, cues]),
) as Record<(typeof courses)[number]['id'], readonly string[]>;
