import type { courseCaptions } from '../../src/service/guides/courses';
import type { GuideStories } from './guideMovie';
import { filmPlanningCourse } from './guidePlanningCourse';
import { filmBuyingCourse } from './guideBuyingCourse';
import { filmBookCourse } from './guideBookCourse';
import { filmBomExcelCourse } from './guideBomExcelCourse';
import { filmKanbanCourse } from './guideKanbanCourse';
import { filmProcedureCourse } from './guideProcedureCourse';
import { filmDocumentCourse } from './guideDocumentCourse';
import { filmLinkedLibraryCourse } from './guideLinkedLibraryCourse';
import { filmTrainingCourse } from './guideTrainingCourse';
import { filmTrainingRecords } from './guideTrainingRecordsCourse';
import { filmLearnerCourse } from './guideLearnerCourse';
import { filmChecksCourse } from './guideChecksCourse';
import { filmStationAuthorCourse } from './guideStationAuthorCourse';
import { filmRevisionCourse } from './guideRevisionCourse';

export const courseStories: GuideStories<typeof courseCaptions> = {
  'course-planning': filmPlanningCourse,
  'course-buying': filmBuyingCourse,
  'course-book': filmBookCourse,
  'course-bom-excel': filmBomExcelCourse,
  'course-kanban': filmKanbanCourse,
  'course-procedure-training': filmProcedureCourse,
  'course-documents': filmDocumentCourse,
  'course-linked-library': filmLinkedLibraryCourse,
  'course-training': filmTrainingCourse,
  'course-training-records': filmTrainingRecords,
  'course-learner': filmLearnerCourse,
  'course-checks': filmChecksCourse,
  'course-station-author': filmStationAuthorCourse,
  'course-revision-followup': filmRevisionCourse,
};
