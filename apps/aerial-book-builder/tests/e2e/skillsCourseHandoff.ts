import { expect, type Browser } from '@playwright/test';
import type { SkillsAssignment } from '../../src/service/skillsClient';
import { button } from './guideMovie';
import { practiceSite } from './skillsPracticeSite';

const site = 'https://staff.example/training/';
const contract = 'companion-v1';
const item = {
  skill_id: 'GAUGE',
  skill: 'Compare the gauge',
  level: 2,
  material: 'Check the reading against the job card.',
  check: 'trainer',
};
const note = 'The reading matched the mark on my practice card.';

export async function verifyCourseHandoff(
  browser: Browser,
  address: string,
  assignment: SkillsAssignment,
  active: () => boolean,
  revoke: () => Promise<void>,
) {
  const url = new URL(address);
  const ticket = url.hash.slice('#personal='.length);
  expect(ticket).toMatch(/^[0-9A-F]{32}$/);
  expect(address).toBe(site + '#personal=' + ticket);
  const files = await practiceSite('training-web');
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
  });
  try {
    let recipient = false;
    let opened = 0;
    let submitted = 0;
    let unauthorized = 0;
    const errors: string[] = [];
    const screen = await phone.newPage();
    screen.on('pageerror', (err) => errors.push(err.message));
    await phone.route('**/*', async (route) => {
      const request = route.request();
      const uri = request.url();
      const reject = () => {
        errors.push('Unexpected request from the training page');
        return route.abort();
      };
      if (!uri.startsWith(site) || uri.includes(ticket)) return reject();
      const path = uri.slice(site.length);
      const headers = await request.allHeaders();
      expect(headers.referer ?? '').not.toContain(ticket);
      if (request.method() === 'GET') {
        const file = files(path);
        return file ? route.fulfill(file) : reject();
      }
      if (request.method() !== 'POST') return reject();
      expect(headers.origin).toBe(url.origin);
      expect(headers['x-pcmrp-contract']).toBe(contract);
      const body = request.postDataJSON();
      const context = {
        actor_sid: recipient ? 'S-1-5-21-1-2-3-1002' : 'S-1-5-21-1-2-3-1244',
        instance_id: '84cefec0-7858-40d5-9e81-ca6a32fed599',
      };
      const envelope = { contract, context };
      if (path === 'api/session') {
        expect(body).toEqual({});
        return route.fulfill({ json: envelope });
      }
      const key = { expected_context: context, station: 'PERSONAL', ticket };
      expect(body).toMatchObject(key);
      if (!recipient || !active()) {
        unauthorized++;
        return route.fulfill({ status: 403, json: { error: 'forbidden' } });
      }
      if (path === 'api/lesson') {
        expect(body).toEqual(key);
        expect(assignment.station_pass).toBeUndefined();
        opened++;
        return route.fulfill({
          json: {
            ...envelope,
            assignment,
            today: '2026-12-25',
            blocked: {},
            course: {
              course_id: assignment.course_id,
              title: assignment.title,
              minutes: 10,
              description: 'Check a sample clip with your trainer.',
              require_signature: true,
              sections: [{ title: 'At the bench', items: [item] }],
            },
            results: [
              {
                skill_id: item.skill_id,
                state: submitted ? 'waiting' : 'open',
                remaining: submitted ? 0 : 1,
              },
            ],
          },
        });
      }
      if (path !== 'api/answer') return reject();
      expect(headers['x-pcmrp-command-id']).toBeTruthy();
      expect(body).toEqual({
        ...key,
        code: assignment.code,
        skill_id: item.skill_id,
        expected_version: '1',
        answers: [],
        confirmed: true,
        note,
        signature: { name: assignment.employee, ink: [] },
      });
      submitted++;
      assignment.version = '2';
      assignment.waiting = 1;
      return route.fulfill({
        json: {
          ...envelope,
          outcome: 'recorded',
          reference: 'TR/' + assignment.code,
          revision: assignment.version,
        },
      });
    });
    async function privacy() {
      const body = screen.locator('body');
      for (const hidden of [ticket, assignment.code, assignment.employee, assignment.title, note]) {
        await expect(body).not.toContainText(hidden);
      }
      expect(await screen.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
    }
    async function follow() {
      await screen.goto('about:blank');
      await screen.goto(address);
      await expect(screen.getByRole('heading', { name: 'Your course link' })).toBeVisible();
      await expect(screen).toHaveURL(site);
      await privacy();
      await button(screen, 'Open my course').click();
    }
    async function blocked() {
      await follow();
      await expect(screen.getByRole('alert')).toContainText('This course link is unavailable.');
      await expect(button(screen, 'Open my course')).toHaveCount(0);
      await privacy();
    }
    await blocked();
    expect(opened).toBe(0);
    recipient = true;
    await follow();
    await expect(screen.getByRole('heading', { name: assignment.title })).toBeVisible();
    await expect(screen.getByRole('heading', { name: item.skill })).toBeVisible();
    await expect(screen.locator('body')).toContainText(assignment.employee);
    await expect(screen.locator('body')).not.toContainText(ticket);
    await screen.getByLabel('Note for your trainer (optional)').fill(note);
    await screen.getByLabel('Sign with your name').fill(assignment.employee);
    await screen.getByRole('checkbox', { name: /I am Sample Learner/ }).check();
    await button(screen, 'Send to my trainer').click();
    await expect(screen.getByRole('main').getByRole('status')).toContainText(
      'Sent to your trainer.',
    );
    const course = screen.getByRole('complementary');
    await expect(course.locator('b')).toHaveText('0 of 1 complete');
    await expect(course.getByRole('progressbar')).toHaveAttribute('value', '0');
    await expect(course.getByRole('progressbar')).toHaveAttribute('max', '1');
    await button(screen.getByRole('main'), 'Finish and sign out').click();
    await expect(screen.getByText(/Use the original link/)).toBeVisible();
    await privacy();
    await revoke();
    expect(active()).toBe(false);
    const before = opened;
    await blocked();
    expect(opened).toBe(before);
    expect(submitted).toBe(1);
    expect(unauthorized).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await phone.close();
  }
}
