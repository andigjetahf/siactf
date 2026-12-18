import { Router } from 'express';
import { authenticate, requireAdmin, requireNotInMaintenance } from '../middleware/auth';
import {
  deleteMyConversation,
  getMyConversationMessages,
  getMySiaStatus,
  listMyConversations,
  sendChatMessage,
} from '../controllers/sia.controller';
import {
  createAdminKnowledge,
  deleteAdminKnowledge,
  getAdminSiaConfig,
  getAdminSiaStatsAndLogs,
  importAdminKnowledgeFile,
  listAdminKnowledge,
  runAdminSandboxChat,
  seedAdminDefaultKnowledge,
  testAdminCloudflareConnection,
  updateAdminKnowledge,
  updateAdminSiaConfig,
} from '../controllers/sia-admin.controller';

const router = Router();

// Student & authenticated Sia endpoints
router.get('/status', authenticate, requireNotInMaintenance, getMySiaStatus);
router.get('/conversations', authenticate, requireNotInMaintenance, listMyConversations);
router.get('/conversations/:id/messages', authenticate, requireNotInMaintenance, getMyConversationMessages);
router.delete('/conversations/:id', authenticate, requireNotInMaintenance, deleteMyConversation);
router.post('/chat', authenticate, requireNotInMaintenance, sendChatMessage);

// Admin Sia configuration, knowledge base & monitoring endpoints
router.get('/admin/config', authenticate, requireAdmin, getAdminSiaConfig);
router.put('/admin/config', authenticate, requireAdmin, updateAdminSiaConfig);
router.post('/admin/test-connection', authenticate, requireAdmin, testAdminCloudflareConnection);
router.post('/admin/test-chat', authenticate, requireAdmin, runAdminSandboxChat);
router.get('/admin/knowledge', authenticate, requireAdmin, listAdminKnowledge);
router.post('/admin/knowledge/seed-defaults', authenticate, requireAdmin, seedAdminDefaultKnowledge);
router.post('/admin/knowledge', authenticate, requireAdmin, createAdminKnowledge);
router.post('/admin/knowledge/import-file', authenticate, requireAdmin, importAdminKnowledgeFile);
router.put('/admin/knowledge/:id', authenticate, requireAdmin, updateAdminKnowledge);
router.delete('/admin/knowledge/:id', authenticate, requireAdmin, deleteAdminKnowledge);
router.get('/admin/stats', authenticate, requireAdmin, getAdminSiaStatsAndLogs);

export default router;
