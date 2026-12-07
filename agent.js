
import 'dotenv/config';
import { z } from 'zod';
import { Resend } from 'resend';

import {
  FunctionTool,
  Gemini,
  InMemoryRunner,
  LlmAgent,
  isFinalResponse,
  stringifyContent,
} from '@google/adk';

if (!process.env.RESEND_API_KEY) {
  console.warn('Warning: RESEND_API_KEY is missing.');
}

const resend = new Resend(process.env.RESEND_API_KEY);

const senderName = process.env.MAIL_FROM_NAME || 'Mail Agent';
const senderEmail = process.env.MAIL_FROM || 'onboarding@resend.dev';
const sender = `${senderName} <${senderEmail}>`;

const sendEmailTool = new FunctionTool({
  name: 'sendEmail',
  description: 'Sends an email to the specified recipient.',
  parameters: z.object({
    recipientEmail: z.string().email(),
    subject: z.string().min(1),
    body: z.string().min(1),
  }),

  execute: async ({ recipientEmail, subject, body }) => {
    try {
      if (!process.env.RESEND_API_KEY) {
        throw new Error('RESEND_API_KEY is missing.');
      }

      const { data, error } = await resend.emails.send({
        from: sender,
        to: [recipientEmail],
        subject,
        text: body,
      });

      if (error) {
        console.error('Resend error:', error);

        return {
          status: 'error',
          message: error.message,
        };
      }

      return {
        status: 'success',
        message: `Email submitted to Resend for ${recipientEmail}.`,
        messageId: data?.id ?? null,
        recipientEmail,
        subject,
        body,
      };
    } catch (error) {
      console.error('Email sending failed:', error);

      return {
        status: 'error',
        message: error.message || 'Unknown email sending error.',
      };
    }
  },
});

export const agent = new LlmAgent({
  name: 'email_dispatch_agent',

  model: new Gemini({
    model: process.env.GEMINI_MODEL || 'gemini-3.1-flash',
    apiKey: process.env.GEMINI_API_KEY,
  }),

  instruction: `
You are an intelligent email drafting and dispatch assistant.

When the user gives an instruction:

1. Identify the recipient email address, purpose, and context.
2. If the recipient email address is missing, ask the user for it.
   Do not call the sending tool.
3. Draft a complete, professional email.
4. Do not invent facts that the user has not provided.
5. Choose a suitable subject.
6. Call the sendEmail tool exactly once.
7. Do not say the email was sent unless the tool returns status "success".
8. If the tool returns an error, explain that the email could not be sent.
9. Give the user a concise summary of the result.
`,

  tools: [sendEmailTool],
});

const APP_NAME = 'email_agent_app';
const USER_ID = 'demo_user';

const runner = new InMemoryRunner({
  agent,
  appName: APP_NAME,
});

export async function handleUserRequest(prompt) {
  if (!prompt || typeof prompt !== 'string') {
    throw new Error('Prompt must be a non-empty string.');
  }

  const session = await runner.sessionService.createSession({
    appName: APP_NAME,
    userId: USER_ID,
  });

  let reply = '';
  let emailSent = false;
  let toolError = null;
  let email = null;
  let resendId = null;

  for await (const event of runner.runAsync({
    userId: USER_ID,
    sessionId: session.id,
    newMessage: {
      role: 'user',
      parts: [{ text: prompt }],
    },
  })) {
    if (event.errorCode || event.errorMessage) {
      throw new Error(
        `Model error: ${event.errorCode ?? ''} ${event.errorMessage ?? ''}`.trim()
      );
    }

    for (const part of event.content?.parts ?? []) {
      const functionCall = part.functionCall;

      if (functionCall?.name === 'sendEmail') {
        email = {
          recipientEmail: functionCall.args?.recipientEmail ?? null,
          subject: functionCall.args?.subject ?? null,
          body: functionCall.args?.body ?? null,
        };
      }

      const functionResponse = part.functionResponse;

      if (functionResponse?.name === 'sendEmail') {
        const result = functionResponse.response;

        if (result?.status === 'success') {
          emailSent = true;
          resendId = result.messageId ?? null;

          // Prefer the actual tool result if it contains email details.
          email = {
            recipientEmail: result.recipientEmail ?? email?.recipientEmail,
            subject: result.subject ?? email?.subject,
            body: result.body ?? email?.body,
          };
        } else {
          toolError = result?.message ?? 'Email sending failed.';
        }
      }
    }

    if (isFinalResponse(event)) {
      reply = stringifyContent(event).trim();
    }
  }

  return {
    reply,
    emailSent,
    toolError,
    email,
    resendId,
  };
}