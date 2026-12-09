import { describe, it, expect, vi, beforeEach } from 'vitest';

const { postMock, signUpMock } = vi.hoisted(() => ({ postMock: vi.fn(), signUpMock: vi.fn() }));
vi.mock('@/api/client', () => ({ authClient: { get: vi.fn(), post: postMock } }));
vi.mock('amazon-cognito-identity-js', () => ({
  CognitoUserPool: vi.fn(function () {
    return { signUp: signUpMock, getCurrentUser: vi.fn() };
  }),
  CognitoUser: vi.fn(),
  AuthenticationDetails: vi.fn(),
  CognitoRefreshToken: vi.fn(),
}));

import { registerViaBackend } from '../backendRegister';
import { CognitoAuthService } from '../cognitoAuth';

const data = { email: 'new@uni.example', username: 'newbie', password: 'Str0ngPwd' };

describe('registration goes through the backend (ACC-03: admin sees new users)', () => {
  beforeEach(() => {
    postMock.mockReset();
    signUpMock.mockReset();
  });

  it('Cognito mode posts to /api/auth/register and never signs up at Cognito directly', async () => {
    postMock.mockResolvedValue({ data: { id: 'sub-1', email: data.email, username: 'newbie', is_approved: false } });

    const result = await new CognitoAuthService().register(data);

    expect(postMock).toHaveBeenCalledWith('/api/auth/register', data);
    expect(signUpMock).not.toHaveBeenCalled();
    expect(result.user.is_approved).toBe(false);
    expect(result.tokens.accessToken).toBe('');
  });

  it('shows the backend message for a rejected input (400)', async () => {
    postMock.mockRejectedValue({ response: { status: 400, data: { detail: 'Password must have numeric characters' } } });

    await expect(registerViaBackend(data)).rejects.toThrow('Password must have numeric characters');
  });

  it('turns a validation list (422) into readable text', async () => {
    postMock.mockRejectedValue({
      response: { status: 422, data: { detail: [{ msg: 'Value error, Password must not exceed 72 bytes' }] } },
    });

    await expect(registerViaBackend(data)).rejects.toThrow(/^Password must not exceed 72 bytes$/);
  });

  it('passes other errors through unchanged', async () => {
    const network = new Error('Network Error');
    postMock.mockRejectedValue(network);

    await expect(registerViaBackend(data)).rejects.toBe(network);
  });
});
