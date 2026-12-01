import React, { useEffect } from 'react';
import Lenis from 'lenis';
import { CursorProvider } from './context/CursorContext';
import { RouteProvider, useRoute } from './context/RouteContext';
import ResumeAura from './components/ResumeAura';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import Hero from './components/Hero';
import About from './components/About';
import Projects from './components/Projects';
import RealTimeDemo from './components/RealTimeDemo';
import Contact from './components/Contact';
import Experience from './components/Experience';
import Achievements from './components/Achievements';
import { warmUpAgent } from './lib/agentClient';

function AppContent() {
    const { currentPage } = useRoute();

    // Start waking the chatbot backend while the visitor looks around.
    useEffect(() => {
        warmUpAgent();
    }, []);

    useEffect(() => {
        const lenis = new Lenis({
            duration: 1.2,
            easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
            smoothWheel: true,
            touchMultiplier: 1.2,
        });

        function raf(time) {
            lenis.raf(time);
            requestAnimationFrame(raf);
        }

        const id = requestAnimationFrame(raf);

        return () => {
            cancelAnimationFrame(id);
            lenis.destroy();
        };
    }, []);

    return (
        // `cursor-hidden-fine` hides the native cursor only on devices that have
        // one (see index.css). Applying cursor-none globally did nothing useful on
        // touch, where ResumeAura — the canvas replacement — never mounts.
        <div className="min-h-screen text-ink cursor-hidden-fine">
            <ResumeAura />
            <Navbar />

            {currentPage === 'agent' ? (
                <main>
                    <RealTimeDemo />
                </main>
            ) : (
                <main>
                    <Hero />
                    <About />
                    <Experience />
                    <Achievements />
                    <Projects />
                    <Contact />
                </main>
            )}

            <Footer />
        </div>
    );
}

function App() {
    return (
        <RouteProvider>
            <CursorProvider>
                <AppContent />
            </CursorProvider>
        </RouteProvider>
    );
}

export default App;
