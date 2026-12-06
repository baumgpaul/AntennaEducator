import { Button, Tooltip } from '@mui/material';
import { Tune } from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import { useAppSelector } from '@/store/hooks';
import { canUseOptimizer } from '@/config/features';
import { RibbonButtons, RibbonGroup } from '@/features/workflow/Workspace';

/** "Optimize…" ribbon group of the PEEC designer: opens the lab with this project (admins, flag). */
function OptimizeButton({ projectId }: { projectId: string | number | undefined }) {
  const user = useAppSelector((state) => state.auth.user);
  const navigate = useNavigate();
  if (!canUseOptimizer(user) || projectId === undefined) return null;
  return (
    <RibbonGroup label="Preview">
      <RibbonButtons>
        <Tooltip title="Optimizer Lab: optimise this design's variables (uses the saved project)">
          <Button startIcon={<Tune />} onClick={() => navigate(`/optimizer?project=${projectId}`)}>
            Optimize…
          </Button>
        </Tooltip>
      </RibbonButtons>
    </RibbonGroup>
  );
}

export default OptimizeButton;
