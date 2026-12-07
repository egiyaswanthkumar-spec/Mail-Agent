
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createClient } from '@supabase/supabase-js';
import { handleUserRequest } from './agent.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
}));

app.use(express.json());

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Supabase environment variables are missing.');
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Health check
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Mail Sender Agent API is running.',
  });
});

// Send email
app.post('/api/send-email', async (req, res) => {
  try {
    const { context } = req.body;

    if (!context || typeof context !== 'string' || !context.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide an email instruction.',
      });
    }

    const result = await handleUserRequest(context);

    // Save the email attempt to Supabase when the agent generated one.
    if (result.email?.recipientEmail) {
      const { error: dbError } = await supabase
        .from('email_history')
        .insert({
          recipient_email: result.email.recipientEmail,
          subject: result.email.subject,
          body: result.email.body,
          status: result.emailSent ? 'sent' : 'failed',
          resend_id: result.resendId,
          error_message: result.toolError,
        });

      if (dbError) {
        console.error('Supabase history insert error:', dbError);
      }
    }

    return res.status(200).json({
      success: true,
      ...result,
    });

  } catch (error) {
    console.error('Send email endpoint error:', error);

    return res.status(500).json({
      success: false,
      message: error.message || 'Internal server error.',
    });
  }
});

// Retrieve email history
app.get('/api/history', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('email_history')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      console.error('History fetch error:', error);

      return res.status(500).json({
        success: false,
        message: 'Unable to retrieve email history.',
      });
    }

    return res.status(200).json({
      success: true,
      history: data,
    });

  } catch (error) {
    console.error('History endpoint error:', error);

    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve email history.',
    });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on port ${PORT}`);
  console.log('Mail Sender Agent is ready.');
});