import { AppLogger, redact, requestContext } from './logger';

describe('redact', () => {
  it.each([
    ['provider failed with hf_abcdefghijklmnopqrstuv', 'provider failed with [redacted]'],
    ['key sk-ant-api03-abcdefghijklmnop end', 'key [redacted] end'],
    ['Authorization: Bearer abc.def.ghi', 'Authorization: [redacted]'],
    ['{"password":"hunter2hunter2","ok":1}', '{"password":"[redacted]","ok":1}'],
    ['postgresql://app:s3cret@db:5432/x', 'postgresql://app:[redacted]@db:5432/x'],
    ['GET /creative/jobs 200 12ms', 'GET /creative/jobs 200 12ms'],
    ['{"message":"{\\"token\\":\\"abc123\\"}"}', '{"message":"{\\"token\\":\\"[redacted]\\"}"}'], // inside a JSON log line
  ])('%s', (input, out) => expect(redact(input)).toBe(out));
});

describe('AppLogger (json)', () => {
  it('writes one JSON object per line with the request id, redacted', () => {
    const lines: string[] = [];
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => (lines.push(String(chunk)), true));
    try {
      requestContext.run({ requestId: 'req-12345678' }, () => new AppLogger('json').log('token=abcdef123456 leaked', 'Test'));
    } finally {
      spy.mockRestore();
    }
    const entry = JSON.parse(lines.join(''));
    expect(entry).toMatchObject({ level: 'log', context: 'Test', requestId: 'req-12345678', message: 'token=[redacted] leaked' });
  });
});
