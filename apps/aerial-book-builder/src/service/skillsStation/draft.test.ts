import { describe, expect, it } from 'vitest';
import { recipientFor } from './draft';

describe('Private course recipient', () => {
  it('keeps one work email address or one international phone number', () => {
    expect(recipientFor('email', '  worker+line@team.example  ')).toBe('worker+line@team.example');
    expect(recipientFor('sms', '+1 (202) 555-0172')).toBe('+12025550172');
    expect(recipientFor('whatsapp', '+44 7700 900-123')).toBe('+447700900123');
  });
  it('rejects multiple people, ambiguous numbers, header injection and foreign URLs', () => {
    for (const bad of [
      'a@b.c,d@e.f',
      'two people@example.com',
      'a@host',
      'a@-example.com',
      '%0acc@mail.test',
      'a@b.co?body=text',
      'a..b@vendor.net',
      'a@b.test\n',
      'a@b.test\r\nbcc:c@d.test',
      'https://example.org',
    ]) {
      expect(recipientFor('email', bad), bad).toBeNull();
    }
    for (const bad of [
      '+123',
      '+01234567',
      '12025550172',
      '+1+12025550172',
      '+12025550172,44203',
      '+12025550172?body=x',
      '+12025550172\n',
      '+12025550172 ext 10',
      '+1234567890123456',
    ]) {
      expect(recipientFor('whatsapp', bad), bad).toBeNull();
      expect(recipientFor('sms', bad), bad).toBeNull();
    }
  });
});
