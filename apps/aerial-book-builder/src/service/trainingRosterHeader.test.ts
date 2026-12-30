import { expect, it } from 'vitest';
import { planPeople, singlePerson } from './skillsMatrices/teamImport';

it('retains a first employee whose ID is also a possible roster header', () => {
  for (const id of ['ID', 'EMPLOYEE_ID']) {
    const rows = [id, '002'].map((employee_id) => ({
      employee_id,
      employee: 'Example',
      station: 'Bench',
      shift: 'Day',
    }));
    const input = rows.map(singlePerson).join('\n');
    for (const header of ['', 'ID,Name,Station,Shift\n', 'Employee ID,Name,Station,Shift\n']) {
      const imported = planPeople(header + input, { employees: [] }, []);
      expect(imported.change.employees).toEqual([id, '002']);
      expect(imported.change.new_people).toEqual(rows);
    }
  }
});

it('only consumes complete roster headings and checks duplicates against the first employee', () => {
  for (const id of ['ID', 'EMPLOYEE_ID']) {
    for (const employee of ['Casey, Day', 'Name', 'Jordan "JJ" North']) {
      const row = { employee_id: id, employee, station: 'Bay 7', shift: 'Night' };
      const text = singlePerson(row);
      for (const heading of [
        '',
        'ID, Name, Station, Shift\n',
        'employee_id,name,station,shift\n',
      ]) {
        const input = heading + text;
        expect(planPeople(input, { employees: [] }, []).change.new_people).toEqual([row]);
        expect(() => planPeople(input + '\n' + text, { employees: [] }, [])).toThrow(/already/);
      }
    }
  }
});

it('distinguishes real template columns from commas inside one quoted value', () => {
  const person = 'ID,"Name,Station",Line,Shift';
  expect(planPeople(person, { employees: [] }, []).change.employees).toEqual(['ID']);
  expect(() => planPeople('Employee ID,Name,Station,Shift', { employees: [] }, [])).toThrow();
  expect(() =>
    planPeople('ID,"Name,Station",Shift\n002,Casey,Line,Day', { employees: [] }, []),
  ).toThrow();
});
