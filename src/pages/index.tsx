import {
  Fragment,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { Menu, Transition } from '@headlessui/react'
import { clsx } from "clsx";
import { M_PLUS_2, Montserrat } from "next/font/google";
import { useTranslation, Trans } from 'react-i18next';
import {
  ChatBubbleLeftIcon,
  ChatBubbleLeftRightIcon,
  CloudArrowDownIcon,
  CodeBracketSquareIcon,
  CubeIcon,
  CubeTransparentIcon,
  LanguageIcon,
  ShareIcon,
  SpeakerWaveIcon,
  SpeakerXMarkIcon,
  Squares2X2Icon,
  SquaresPlusIcon,
  VideoCameraIcon,
  VideoCameraSlashIcon,
  WrenchScrewdriverIcon,
  SignalIcon,
  AcademicCapIcon,
  PresentationChartBarIcon,
} from "@heroicons/react/24/outline";
import { IconBrain } from '@tabler/icons-react';

import { MenuButton } from "@/components/menuButton";
import { AssistantText } from "@/components/assistantText";
import { SubconciousText } from "@/components/subconciousText";
import { AddToHomescreen } from "@/components/addToHomescreen";
import { Alert } from "@/components/alert";
import { UserText } from "@/components/userText";
import { ChatLog } from "@/components/chatLog";
import VrmViewer from "@/components/vrmViewer";
import VideoAvatarViewer from "@/components/videoAvatarViewer";
import { MessageInputContainer } from "@/components/messageInputContainer";
import { Introduction } from "@/components/introduction";
import { ArbiusIntroduction } from "@/components/arbiusIntroduction";
import { LoadingProgress } from "@/components/loadingProgress";
import { DebugPane } from "@/components/debugPane";
import { Settings } from "@/components/settings";
import { EmbeddedWebcam } from "@/components/embeddedWebcam";
import { Moshi } from "@/features/moshi/components/Moshi";

import { ViewerContext } from "@/features/vrmViewer/viewerContext";
import { VideoAvatarContext } from "@/features/videoAvatar/videoAvatarContext";
import { stageSync } from "@/features/stageSync/stageSync";
import { Message, Role } from "@/features/chat/messages";
import { ChatContext } from "@/features/chat/chatContext";
import { AlertContext } from "@/features/alert/alertContext";

import { config, updateConfig } from '@/utils/config';
import { useScreenWakeLock } from "@/hooks/useScreenWakeLock";
import { isTauri } from '@/utils/isTauri';
import { langs } from '@/i18n/langs';
import { VrmStoreProvider } from "@/features/vrmStore/vrmStoreContext";
import { AmicaLifeContext } from "@/features/amicaLife/amicaLifeContext";
import { ChatModeText } from "@/components/chatModeText";

import { TimestampedPrompt } from "@/features/amicaLife/eventHandler";
import { handleChatLogs } from "@/features/externalAPI/externalAPI";
import { VerticalSwitchBox } from "@/components/switchBox";
import { ThoughtText } from "@/components/thoughtText";

const m_plus_2 = M_PLUS_2({
  variable: "--font-m-plus-2",
  display: "swap",
  preload: false,
});

const montserrat = Montserrat({
  variable: "--font-montserrat",
  display: "swap",
  subsets: ["latin"],
});

function detectVRHeadset() {
  const userAgent = navigator.userAgent.toLowerCase();

  // Meta Quest detection
  // Quest 2 and 3 both use "oculus" in their user agent
  const isQuest = userAgent.includes('oculus') ||
                  userAgent.includes('quest 2') ||
                  userAgent.includes('quest 3');

  // Vision Pro detection
  // visionOS is the specific identifier for Apple Vision Pro
  const isVisionPro = userAgent.includes('visionos') ||
                      userAgent.includes('xros');

  // Detailed device information
  let deviceInfo = {
    isVRDevice: isQuest || isVisionPro,
    deviceType: '',
    browserInfo: userAgent
  };

  if (isQuest) {
    deviceInfo.deviceType = 'quest-3';
    if (userAgent.includes('quest 3')) {
      deviceInfo.deviceType = 'quest-3';
    } else if (userAgent.includes('quest 2')) {
      deviceInfo.deviceType = 'quest-2';
    }
  } else if (isVisionPro) {
    deviceInfo.deviceType = 'vision-pro';
  }

  return deviceInfo;
}


export default function Home() {
  const { t, i18n } = useTranslation();
  const currLang = i18n.resolvedLanguage;
  const { viewer } = useContext(ViewerContext);
  const { videoAvatar } = useContext(VideoAvatarContext);
  const { alert } = useContext(AlertContext);
  const { chat: bot } = useContext(ChatContext);
  const { amicaLife: amicaLife } = useContext(AmicaLifeContext);

  const [chatSpeaking, setChatSpeaking] = useState(false);
  const [chatProcessing, setChatProcessing] = useState(false);
  const [chatLog, setChatLog] = useState<Message[]>([]);
  const [assistantMessage, setAssistantMessage] = useState("");
  const [userMessage, setUserMessage] = useState("");
  const [thoughtMessage, setThoughtMessage] = useState("");
  const [shownMessage, setShownMessage] = useState<Role>("system");
  const [subconciousLogs, setSubconciousLogs] = useState<TimestampedPrompt[]>([]);

  // Video Avatar (primary) vs 3D VRM (backup) & second-screen Stage Projector state
  const [videoAvatarEnabled, setVideoAvatarEnabled] = useState(false);
  const [stageConnected, setStageConnected] = useState(false);
  const [stageShowSubtitles, setStageShowSubtitles] = useState(true);
  const [stageAudioOnProjector, setStageAudioOnProjector] = useState(false);
  const [vrmOperatorPanelCollapsed, setVrmOperatorPanelCollapsed] = useState(false);

  // showContent exists to allow ssr
  // otherwise issues from usage of localStorage and window will occur
  const [showContent, setShowContent] = useState(false);

  const [showArbiusIntroduction, setShowArbiusIntroduction] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showChatLog, setShowChatLog] = useState(false);
  // Event mode: hides the Amica menus and chat log so the operator screen only shows Nara,
  // the segment bar, the mic and Stop.
  const [eventMode, setEventMode] = useState(false);
  // Operator laptop must not dim or sleep during the show.
  useScreenWakeLock();
  const [showDebug, setShowDebug] = useState(false);
  const [showChatMode, setShowChatMode] = useState(false);
  const [showSubconciousText, setShowSubconciousText] = useState(false);
  const [showMoshi, setShowMoshi] = useState(false);

  // null indicates havent loaded config yet
  const [muted, setMuted] = useState<boolean|null>(null);
  const [webcamEnabled, setWebcamEnabled] = useState(false);
  const [showLanguageSelector, setShowLanguageSelector] = useState(false);

  const [showStreamWindow, setShowStreamWindow] = useState(false);
  const videoRef = useRef(null);

  const [isARSupported, setIsARSupported] = useState(false);
  const [isVRSupported, setIsVRSupported] = useState(false);

  const [isVRHeadset, setIsVRHeadset] = useState(false);


  useEffect(() => {
    amicaLife.checkSettingOff(!showSettings);
  }, [showSettings, amicaLife]);

  useEffect(() => {
    if (muted === null) {
      setMuted(config('tts_muted') === 'true');
    }

    setVideoAvatarEnabled(config("video_avatar_enabled") === "true");
    setStageShowSubtitles(config("stage_show_subtitles") !== "false");
    setStageAudioOnProjector(config("stage_audio_on_projector") === "true");
    setEventMode(config("event_mode") === "true");

    setShowArbiusIntroduction(config("show_arbius_introduction") === 'true');

    if (config("bg_color") !== '') {
      document.body.style.backgroundColor = config("bg_color");
    } else {
      document.body.style.backgroundImage = `url(${config("bg_url")})`;
    }
  }, []);

  const broadcastCurrentStageState = (
    override?: Partial<{
      videoEnabled: boolean;
      showSubtitles: boolean;
      stageAudio: boolean;
      idleUrl: string;
      posterUrl: string;
    }>,
  ) => {
    const useVideo = override?.videoEnabled ?? (config("video_avatar_enabled") === "true");
    const showSubs = override?.showSubtitles ?? (config("stage_show_subtitles") !== "false");
    const audioOnProj = override?.stageAudio ?? (config("stage_audio_on_projector") === "true");

    const health = videoAvatar.getState().lastHealth;
    const serverUrl = videoAvatar.getServerUrl();
    const useRemoteIdle = Boolean(serverUrl && health?.ok && health?.hasIdle);
    const cacheBust = health?.checkedAt ? `?v=${health.checkedAt}` : "";

    const idleUrl =
      override?.idleUrl ||
      (useRemoteIdle
        ? `${serverUrl}/idle${cacheBust}`
        : config("video_avatar_idle_url") || "/avatar/nara_idle.mp4");
    const posterUrl =
      override?.posterUrl ||
      (useRemoteIdle
        ? `${serverUrl}/poster${cacheBust}`
        : config("video_avatar_poster_url") || "/avatar/nara_poster.jpg");

    stageSync.broadcastState({
      mode: useVideo ? "video" : "vrm",
      idleUrl,
      posterUrl,
      vrmUrl: config("vrm_url") || "/avatar/model.glb",
      bgColor: config("bg_color") || "#1c2a3a",
      bgUrl: config("bg_url") || "",
      showSubtitles: showSubs,
      stageAudio: audioOnProj,
    });
  };

  useEffect(() => {
    const unsubscribe = stageSync.subscribe((msg) => {
      if (msg.type === "stage_ping") {
        setStageConnected(true);
        stageSync.post({ type: "stage_pong", ts: Date.now() });
        broadcastCurrentStageState();
      } else if (msg.type === "stage_pong") {
        setStageConnected(true);
        broadcastCurrentStageState();
      } else if (msg.type === "stage_bye") {
        setStageConnected(false);
      }
    });

    stageSync.post({ type: "stage_ping", ts: Date.now() });
    return () => {
      unsubscribe();
    };
  }, []);

  const switchToVrmMode = async () => {
    await bot.interrupt();
    await updateConfig("video_avatar_enabled", "false");
    setVideoAvatarEnabled(false);
    broadcastCurrentStageState({ videoEnabled: false });
  };

  const switchToVideoMode = async () => {
    await bot.interrupt();
    await updateConfig("video_avatar_enabled", "true");
    setVideoAvatarEnabled(true);
    broadcastCurrentStageState({ videoEnabled: true });
  };

  const handleToggleStageSubtitles = async () => {
    const next = !stageShowSubtitles;
    setStageShowSubtitles(next);
    await updateConfig("stage_show_subtitles", next ? "true" : "false");
    broadcastCurrentStageState({ showSubtitles: next });
  };

  const handleToggleStageAudio = async () => {
    const next = !stageAudioOnProjector;
    setStageAudioOnProjector(next);
    await updateConfig("stage_audio_on_projector", next ? "true" : "false");
    broadcastCurrentStageState({ stageAudio: next });
  };

  const handleOpenStageWindow = () => {
    window.open("/stage/", "nara_stage_projector", "noopener=no");
    setTimeout(() => {
      stageSync.post({ type: "stage_ping", ts: Date.now() });
      broadcastCurrentStageState();
    }, 800);
  };

  useEffect(() => {
    if (viewer && videoRef.current && showStreamWindow) {
      viewer.startStreaming(videoRef.current);
    } else {
      viewer.stopStreaming();
    }
  }, [viewer, videoRef, showStreamWindow]);

  function toggleTTSMute() {
    updateConfig('tts_muted', config('tts_muted') === 'true' ? 'false' : 'true')
    setMuted(config('tts_muted') === 'true')
  }

  const toggleState = (
    setFunc: React.Dispatch<React.SetStateAction<boolean>>, 
    deps: React.Dispatch<React.SetStateAction<boolean>>[],
  ) => {
    setFunc(prev => {
      if (!prev) {
        deps.forEach(dep => dep(false));
      } 
      return !prev;
    });
  };
  
  const toggleChatLog = () => {
    toggleState(setShowChatLog, [setShowSubconciousText, setShowChatMode]);
  };
  
  const toggleShowSubconciousText = () => {
    if (subconciousLogs.length !== 0) {
      toggleState(setShowSubconciousText, [setShowChatLog, setShowChatMode]);
    }
  };
  
  const toggleChatMode = () => {
    toggleState(setShowChatMode, [setShowChatLog, setShowSubconciousText]);
  };

  const toggleXR = async (immersiveType: XRSessionMode) => {
    console.log('Toggle XR', immersiveType);

    if (! window.navigator.xr) {
      console.error("WebXR not supported");
      return;
    }
    if (! await window.navigator.xr.isSessionSupported(immersiveType)) {
      console.error("Session not supported");
      return;
    }

    if (! viewer.isReady) {
      console.error("Viewer not ready");
      return;
    }

    // TODO should hand tracking be required?
    let optionalFeatures: string[] = [
      'hand-tracking',
      'local-floor',
    ];
    if (immersiveType === 'immersive-ar') {
      optionalFeatures.push('dom-overlay');
    }

    const sessionInit = {
      optionalFeatures,
      domOverlay: { root: document.body },
    };

    if (viewer.currentSession) {
      viewer.onSessionEnded();

      try {
        await viewer.currentSession.end();
      } catch (err) {
        // some times session already ended not due to user interaction
        console.warn(err);
      }

      // @ts-ignore
      if (window.navigator.xr.offerSession !== undefined) {
        // @ts-ignore
        const session = await navigator.xr?.offerSession(immersiveType, sessionInit);
        viewer.onSessionStarted(session, immersiveType);
      }
      return;
    }

    // @ts-ignore
    if (window.navigator.xr.offerSession !== undefined ) {
      // @ts-ignore
      const session = await navigator.xr?.offerSession(immersiveType, sessionInit);
      viewer.onSessionStarted(session, immersiveType);
      return;
    }

    try {
      const session = await window.navigator.xr.requestSession(immersiveType, sessionInit);

      viewer.onSessionStarted(session, immersiveType);
    } catch (err) {
      console.error(err);
    }

  }


  useEffect(() => {
    bot.initialize(
      amicaLife,
      viewer,
      alert,
      setChatLog,
      setUserMessage,
      setAssistantMessage,
      setThoughtMessage,
      setShownMessage,
      setChatProcessing,
      setChatSpeaking,
    );

    // TODO remove in future
    // this change was just to make naming cleaner
    if (config("tts_backend") === 'openai') {
      updateConfig("tts_backend", "openai_tts");
    }
  }, [bot, viewer]);

  useEffect(() => {
    amicaLife.initialize(
      viewer,
      bot,
      setSubconciousLogs,
      chatSpeaking,
    );
  }, [amicaLife, bot, viewer]);

  useEffect(() => {
    handleChatLogs(chatLog);
  }, [chatLog]);

  const toggleEventMode = () => {
    setEventMode((prev) => {
      const next = !prev;
      updateConfig("event_mode", next ? "true" : "false");
      if (next) {
        setShowChatLog(false);
        setShowChatMode(false);
        setShowSubconciousText(false);
      }
      return next;
    });
  };

  // this exists to prevent build errors with ssr
  useEffect(() => setShowContent(true), []);
  if (!showContent) return <></>;

  return (
    <div className={clsx(
      m_plus_2.variable,
      montserrat.variable,
    )}>
      {showStreamWindow && 

      <div className="fixed top-1/3 right-4 w-[200px] h-[150px] z-0">
        <video
          ref={videoRef} 
          autoPlay
          muted
          playsInline
          className="w-full h-full object-cover rounded-lg shadow-lg outline outline-2 outline-red-500"
        />
      </div> }

      { config("youtube_videoid") !== '' && (
        <div className="fixed video-container w-full h-full z-0">
          <iframe
            className="w-full h-full"
            src={`https://www.youtube.com/embed/${config("youtube_videoid")}?&autoplay=1&mute=1&playsinline=1&loop=1&controls=0&disablekb=1&fs=0&playlist=${config("youtube_videoid")}`}
            frameBorder="0"></iframe>
        </div>
      )}

      <Introduction open={config("show_introduction") === 'true'} />
      <ArbiusIntroduction open={showArbiusIntroduction} close={() => setShowArbiusIntroduction(false)} />

      <LoadingProgress />

      { webcamEnabled && <EmbeddedWebcam setWebcamEnabled={setWebcamEnabled} /> }
      { showDebug && <DebugPane onClickClose={() => setShowDebug(false) }/> }
      { config("chatbot_backend") === "moshi" && <Moshi setAssistantText={setAssistantMessage}/>  }

      <VrmStoreProvider>
        {videoAvatarEnabled ? (
          <VideoAvatarViewer
            controller={videoAvatar}
            mutedPlayback={stageAudioOnProjector}
            showOperatorPanel={true}
            stageConnected={stageConnected}
            stageShowSubtitles={stageShowSubtitles}
            stageAudioOnProjector={stageAudioOnProjector}
            onToggleStageSubtitles={handleToggleStageSubtitles}
            onToggleStageAudio={handleToggleStageAudio}
            onOpenStageWindow={handleOpenStageWindow}
            onSwitchToVrm={switchToVrmMode}
            onServerUrlChanged={(_url, remoteAssets) =>
              broadcastCurrentStageState(remoteAssets)
            }
          />
        ) : (
          <>
            <VrmViewer chatMode={showChatMode} />
            {/* Compact top-right operator panel in 3D VRM backup mode */}
            <div className="fixed right-3 top-3 z-30 flex flex-col items-end">
              {vrmOperatorPanelCollapsed ? (
                <button
                  type="button"
                  onClick={() => setVrmOperatorPanelCollapsed(false)}
                  className="flex items-center gap-2 rounded-full border border-white/20 bg-slate-900/80 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md hover:bg-slate-800/90"
                >
                  <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
                  <span>Mode 3D VRM (Cadangan)</span>
                  {stageConnected && (
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                      Stage
                    </span>
                  )}
                </button>
              ) : (
                <div className="w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-white/15 bg-slate-900/85 p-3 text-xs text-slate-100 shadow-2xl backdrop-blur-md space-y-2">
                  <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/10">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
                      <span className="font-bold text-white">Mode 3D VRM (Cadangan)</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setVrmOperatorPanelCollapsed(true)}
                      className="rounded px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/10 hover:text-white"
                    >
                      Sembunyikan
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-300">
                    TTS Aktif: <span className="font-semibold text-white">{config("tts_backend")}</span> (id-ID-GadisNeural)
                  </p>

                  <button
                    type="button"
                    onClick={switchToVideoMode}
                    className="w-full rounded-md bg-sky-600 px-2.5 py-1.5 font-semibold text-white hover:bg-sky-500"
                  >
                    Pindah ke Mode Video Avatar (Utama)
                  </button>

                  <div className="pt-2 border-t border-white/10 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleOpenStageWindow}
                        className="flex-1 rounded-md bg-indigo-600 px-2.5 py-1.5 font-semibold text-white hover:bg-indigo-500"
                      >
                        Buka Layar Proyektor (/stage)
                      </button>
                      <span
                        className={clsx(
                          "rounded px-1.5 py-1 text-[10px] font-semibold",
                          stageConnected
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-slate-700 text-slate-300",
                        )}
                      >
                        {stageConnected ? "Terhubung" : "Offline"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-300">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={stageShowSubtitles}
                          onChange={handleToggleStageSubtitles}
                          className="rounded border-slate-500 bg-slate-800 text-indigo-500"
                        />
                        <span>Subtitle Proyektor</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={stageAudioOnProjector}
                          onChange={handleToggleStageAudio}
                          className="rounded border-slate-500 bg-slate-800 text-indigo-500"
                        />
                        <span>Audio di Proyektor</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
        {showSettings && (
          <Settings
            onClickClose={() => setShowSettings(false)}
          />
        )}
      </VrmStoreProvider>

      <MessageInputContainer
        isChatProcessing={chatProcessing}
        isChatSpeaking={chatSpeaking}
      />

      {eventMode && (
        <button
          type="button"
          onClick={toggleEventMode}
          title="Keluar dari Mode Acara (menampilkan lagi menu dan pengaturan)"
          className="absolute z-10 m-2 rounded-full border border-white/15 bg-slate-900/60 px-3 py-1 text-[11px] font-semibold text-slate-300 backdrop-blur-md hover:bg-slate-800/90 hover:text-white"
        >
          Mode Acara · keluar
        </button>
      )}

      {/* main menu */}
      {!eventMode && (
      <div className="absolute z-10 m-2">
        <div className="grid grid-flow-col gap-[8px] place-content-end mt-2 bg-slate-800/40 rounded-md backdrop-blur-md shadow-sm">
          <div className='flex flex-col justify-center items-center p-1 space-y-3'>
            <MenuButton
              large={isVRHeadset}
              icon={PresentationChartBarIcon}
              onClick={toggleEventMode}
              label="Mode Acara: sembunyikan menu"
            />

            <MenuButton
              large={isVRHeadset}
              icon={WrenchScrewdriverIcon}
              onClick={() => setShowSettings(true)}
              label="show settings"
            />

            {showChatLog ? (
              <MenuButton
                large={isVRHeadset}
                icon={ChatBubbleLeftIcon}
                onClick={toggleChatLog}
                label="hide chat log"
              />
            ) : (
              <MenuButton
                large={isVRHeadset}
                icon={ChatBubbleLeftRightIcon}
                onClick={toggleChatLog}
                label="show chat log"
              />
            )}

            { muted ? (
              <MenuButton
                large={isVRHeadset}
                icon={SpeakerXMarkIcon}
                onClick={toggleTTSMute}
                label="unmute"
              />
            ) : (
              <MenuButton
                large={isVRHeadset}
                icon={SpeakerWaveIcon}
                onClick={toggleTTSMute}
                label="mute"
              />
            )}

            { webcamEnabled ? (
              <MenuButton
                large={isVRHeadset}
                icon={VideoCameraIcon}
                onClick={() => setWebcamEnabled(false)}
                label="disable webcam"
              />
            ) : (
              <MenuButton
                large={isVRHeadset}
                icon={VideoCameraSlashIcon}
                onClick={() => setWebcamEnabled(true)}
                label="enable webcam"
              />
            )}

            {/* Nara: tombol share/import dihapus (bergantung pada layanan upstream). */}

            { showSubconciousText ? (
              <MenuButton
                large={isVRHeadset}
                icon={IconBrain}
                onClick={toggleShowSubconciousText}
                label="hide subconscious"
              />
            ) : (
              <MenuButton
                large={isVRHeadset}
                icon={IconBrain}
                onClick={toggleShowSubconciousText}
                label="show subconscious"
              />
            )}

            {/* Temp Disable : WebXR */}
            {/*<MenuButton
              large={isVRHeadset}
              icon={CubeTransparentIcon}
              disabled={!isARSupported}
              onClick={() => toggleXR('immersive-ar')}
              label="Augmented Reality"
            />

            <MenuButton
              large={isVRHeadset}
              icon={CubeIcon}
              disabled={!isVRSupported}
              onClick={() => toggleXR('immersive-vr')}
              label="Virtual Reality"
            />*/}

            <MenuButton
              large={isVRHeadset}
              icon={CodeBracketSquareIcon}
              onClick={() => setShowDebug(true)}
              label="debug"
            />

            {/* Temp Disable : WebXR */}
            {/* { showChatMode ? (
              <MenuButton
                large={isVRHeadset}
                icon={Squares2X2Icon}
                disabled={viewer.currentSession !== null}
                onClick={toggleChatMode}
                label="hide chat mode"
              />
            ) : (
              <MenuButton
                large={isVRHeadset}
                icon={SquaresPlusIcon}
                disabled={viewer.currentSession !== null}
                onClick={toggleChatMode}
                label="show chat mode"
              />
            )} */}

            <div className="flex flex-row items-center space-x-2">
                <VerticalSwitchBox
                  value={showChatMode}
                  label={""}
                  onChange={toggleChatMode}
                />
            </div>

            <div className="flex flex-row items-center space-x-2">
              { showStreamWindow ? (
                <SignalIcon
                  className="h-7 w-7 text-white opacity-100 hover:opacity-50 active:opacity-100 hover:cursor-pointer"
                  aria-hidden="true"
                  onClick={() => setShowStreamWindow(false)}
                />
              ) : (
                <SignalIcon
                  className="h-7 w-7 text-white opacity-50 hover:opacity-100 active:opacity-100 hover:cursor-pointer"
                  aria-hidden="true"
                  onClick={() => setShowStreamWindow(true)}
                />
              )}
            </div>
            
          </div>
        </div>    
      </div>
      )}

      {showChatLog && !eventMode && <ChatLog messages={chatLog} />}

      {/* Normal chat text */}
      {!showSubconciousText && ! showChatLog && ! showChatMode && (
        <>
          { shownMessage === 'assistant' && (
            <AssistantText message={assistantMessage} />
          )}
          { shownMessage === 'user' && (
            <UserText message={userMessage} />
          )}
        </>
      )}

      {/* Thought text */}
      {thoughtMessage !== "" && <ThoughtText message={thoughtMessage}/>}

      {/* Chat mode text */}
      {showChatMode && <ChatModeText messages={chatLog}/>}

      {/* Subconcious stored prompt text */}
      {showSubconciousText && <SubconciousText messages={subconciousLogs}/>}

      <AddToHomescreen />

      <Alert />
    </div>
  );
}