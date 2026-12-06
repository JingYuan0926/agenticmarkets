import { Market } from '@/components/parallax/Market';
import { ParallaxProvider } from '@/components/parallax-app/ParallaxProvider';

// ParallaxProvider gives the board its chain client (and the browser key from /playground, if any).
export default function Home() {
  return (
    <ParallaxProvider>
      <Market />
    </ParallaxProvider>
  );
}
