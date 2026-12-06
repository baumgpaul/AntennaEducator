import { ListItem, ListItemButton, ListItemIcon, ListItemText } from '@mui/material';
import { Tune } from '@mui/icons-material';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAppSelector } from '@/store/hooks';
import { canUseOptimizer } from '@/config/features';

/** Sidebar entry for the Optimizer Lab (preview, admins); loaded only in builds with the flag. */
function OptimizerNavItem() {
  const user = useAppSelector((state) => state.auth.user);
  const navigate = useNavigate();
  const location = useLocation();
  if (!canUseOptimizer(user)) return null;
  return (
    <ListItem disablePadding>
      <ListItemButton selected={location.pathname.startsWith('/optimizer')} onClick={() => navigate('/optimizer')}>
        <ListItemIcon>
          <Tune />
        </ListItemIcon>
        <ListItemText primary="Optimizer Lab" secondary="Preview" />
      </ListItemButton>
    </ListItem>
  );
}

export default OptimizerNavItem;
