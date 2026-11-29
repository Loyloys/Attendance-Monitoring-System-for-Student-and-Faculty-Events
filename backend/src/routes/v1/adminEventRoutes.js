import { Router } from 'express';
import * as controller from '../../controllers/adminEventController.js';
import { requireAdmin } from '../../middleware/admin.js';
import { reportGenerationLimiter } from '../../middleware/rateLimits.js';
import { asyncRoute } from '../../utils/errors.js';

const router = Router();
router.use('/admin', requireAdmin);
router.route('/admin/events/').get(asyncRoute(controller.list)).post(asyncRoute(controller.list));
router.route('/admin/events/:eventId/').get(asyncRoute(controller.detail)).patch(asyncRoute(controller.detail));
router.post('/admin/events/:eventId/cancel/', asyncRoute(controller.cancel));
router.route('/admin/events/:eventId/qr/').get(asyncRoute(controller.qr)).post(asyncRoute(controller.qr));
router.post('/admin/events/:eventId/certificates/', reportGenerationLimiter, asyncRoute(controller.issue));
router.get('/admin/events/:eventId/qr/status/', asyncRoute(controller.qrStatus));
router.get('/admin/events/:eventId/registrants/', asyncRoute(controller.listRegistrants));
router.post('/admin/events/:eventId/archive/', asyncRoute(controller.archive));
router.post('/admin/events/:eventId/restore/', asyncRoute(controller.restore));
router.get('/admin/archive/', asyncRoute(controller.listArchived));

export default router;
