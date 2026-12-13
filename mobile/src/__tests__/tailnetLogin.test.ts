import * as WebBrowser from 'expo-web-browser';

import { openTailnetLogin, signInWithSheet } from '../network/tailnetLogin';
import {
  dismissLoginSheet,
  readAuthURL,
  readStatus,
  signInToTailnet,
  waitForConnection,
} from '../network/tailnetNode';

jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(),
  dismissAuthSession: jest.fn(),
  dismissBrowser: jest.fn(),
}));

jest.mock('../network/tailnetNode', () => ({
  dismissLoginSheet: jest.fn(() => true),
  readAuthURL: jest.fn(() => ''),
  readStatus: jest.fn(),
  signInToTailnet: jest.fn(),
  waitForConnection: jest.fn(),
}));

const openSheet = WebBrowser.openAuthSessionAsync as jest.Mock;
const dismiss = dismissLoginSheet as jest.Mock;
const status = readStatus as jest.Mock;
const startLogin = signInToTailnet as jest.Mock;
const wait = waitForConnection as jest.Mock;
const authURL = readAuthURL as jest.Mock;

describe('signInWithSheet', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('opens one sheet and shows the newer link instead of opening it', async () => {
    startLogin.mockResolvedValue('https://login.example/old');
    openSheet.mockResolvedValue({ type: 'dismiss' });
    wait.mockResolvedValue(false);
    status.mockReturnValue({ state: 'needs-auth', authURL: 'https://login.example/new' });
    authURL.mockReturnValue('https://login.example/new');

    const outcome = await signInWithSheet();

    expect(openSheet).toHaveBeenCalledTimes(1);
    expect(openSheet).toHaveBeenCalledWith('https://login.example/old');
    expect(outcome).toEqual({ connected: false, freshURL: 'https://login.example/new' });
  });

  it('reports a finished sign-in and no fresh link', async () => {
    startLogin.mockResolvedValue('https://login.example/old');
    openSheet.mockResolvedValue({ type: 'dismiss' });
    wait.mockResolvedValue(true);

    const outcome = await signInWithSheet();

    expect(openSheet).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ connected: true, freshURL: '' });
  });

  it('gives the same link back when Tailscale did not replace it', async () => {
    startLogin.mockResolvedValue('https://login.example/old');
    openSheet.mockResolvedValue({ type: 'dismiss' });
    wait.mockResolvedValue(false);
    status.mockReturnValue({ state: 'needs-auth', authURL: 'https://login.example/old' });
    authURL.mockReturnValue('https://login.example/old');

    const outcome = await signInWithSheet();

    expect(outcome).toEqual({ connected: false, freshURL: '' });
  });
});

describe('openTailnetLogin', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('closes the sheet as soon as the node connects', async () => {
    jest.useFakeTimers();
    try {
      status.mockReturnValue({ state: 'needs-auth', authURL: '' });
      // The person never closes the page by hand in this test.
      openSheet.mockReturnValue(new Promise(() => undefined));

      const run = openTailnetLogin('https://login.example');

      status.mockReturnValue({ state: 'connected' });
      jest.advanceTimersByTime(1_000);
      await run;

      expect(dismiss).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
