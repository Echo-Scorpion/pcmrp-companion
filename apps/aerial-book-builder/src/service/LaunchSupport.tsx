const advice = {
  setup:
    'Ask your administrator to run the approved Companion installer with the connection prepared for this computer. Then reopen Companion. Reference OP-SETUP.',
  practice:
    'Ask your administrator to verify this practice profile on this computer. Keep the existing practice data intact. Reference OP-PRACTICE.',
  mode: 'The application mode could not be established. Close and reopen the app. If this continues, give support the time and reference OP-MODE.',
  launch:
    'Companion could not open its workspace. Reopen the app. If this continues, give support the time and reference OP-LAUNCH.',
};

export function LaunchSupport({ cause }: { cause: keyof typeof advice }) {
  return <p className="mt-3 max-w-prose text-steel">{advice[cause]}</p>;
}
